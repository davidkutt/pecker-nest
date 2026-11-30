/**
 * A small stand-in for QMD's HTTP MCP server (`qmd mcp --http`, QMD 2.9.x), for the knowledge-base
 * scenarios in run.ts. Node standard library only; no models, no index.
 *
 * What it imitates (docs/research/qmd-kb.md): Streamable HTTP without sessions or authentication,
 * JSON responses, `GET /mcp` answered with 405 (no server-to-client stream), `GET /health`, and the
 * Origin/Host screen in front of every route (403 for a non-loopback `Origin`, or a `Host` that is
 * neither loopback nor in `allowedHosts`). The tools are QMD's five read-only tools; `query`,
 * `get` and `status` answer from made-up notes, `multi_get` and `metadata` answer empty.
 *
 * Every request is recorded with its method, tool name and the `Origin` and `Host` headers.
 */

import { createServer, type IncomingMessage, type Server } from "node:http";

export interface QmdRequest {
	httpMethod: string;
	path: string;
	/** JSON-RPC method; undefined for GET and for bodies that are no JSON-RPC message. */
	rpcMethod: string | undefined;
	/** `params.name` of a `tools/call`. */
	tool: string | undefined;
	args: Record<string, unknown> | undefined;
	origin: string | undefined;
	host: string | undefined;
	/** The status the mock answered with. */
	status: number;
}

/** A made-up collection; fixtures never use a real notes repository's names (docs/tasks/qmd-kb.md). */
export const MOCK_COLLECTION = "field-guide";
export const MOCK_NOTE = "conventions/errors.md";
export const MOCK_SNIPPET = "Wrap HTTP client errors in a typed result and log the request id.";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };
const TOOLS = [
	{
		name: "query",
		title: "Query",
		description: "Search the knowledge base using a query document: one or more typed sub-queries (lex, vec, hyde) combined for best recall.",
		annotations: READ_ONLY,
		inputSchema: {
			type: "object",
			properties: {
				query: { type: "string", description: "Plain-text query, auto-expanded. Mutually exclusive with 'searches'." },
				searches: {
					type: "array",
					maxItems: 10,
					items: { type: "object", properties: { type: { type: "string", enum: ["lex", "vec", "hyde"] }, query: { type: "string" } }, required: ["type", "query"] },
				},
				limit: { type: "number" },
				minScore: { type: "number" },
				candidateLimit: { type: "number" },
				collections: { type: "array", items: { type: "string" } },
				filter: { type: "object" },
				intent: { type: "string" },
				rerank: { type: "boolean" },
			},
		},
	},
	{
		name: "get",
		title: "Get Document",
		description: "Retrieve the full content of a document by its file path or docid.",
		annotations: READ_ONLY,
		inputSchema: {
			type: "object",
			properties: { file: { type: "string" }, fromLine: { type: "number" }, maxLines: { type: "number" }, lineNumbers: { type: "boolean" } },
			required: ["file"],
		},
	},
	{
		name: "multi_get",
		title: "Multi-Get Documents",
		description: "Retrieve multiple documents by glob pattern, comma-separated list or docids.",
		annotations: READ_ONLY,
		inputSchema: { type: "object", properties: { pattern: { type: "string" }, maxBytes: { type: "number" } }, required: ["pattern"] },
	},
	{
		name: "status",
		title: "Index Status",
		description: "Show the status of the QMD index: collections, document counts, and health information.",
		annotations: READ_ONLY,
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "metadata",
		title: "Metadata Discovery",
		description: "Discover metadata keys, types and value counts to filter on.",
		annotations: READ_ONLY,
		inputSchema: { type: "object", properties: { collections: { type: "array", items: { type: "string" } } } },
	},
];

function isLoopback(hostname: string): boolean {
	const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
	return h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h);
}

function hostnameOf(value: string, prefix = ""): string | undefined {
	try {
		return new URL(`${prefix}${value}`).hostname;
	} catch {
		return undefined;
	}
}

function toolResult(name: string, args: Record<string, unknown>) {
	const text = (value: string) => ({ content: [{ type: "text", text: value }] });
	switch (name) {
		case "query": {
			const results = [{ docid: "#a1b2c3", file: `${MOCK_COLLECTION}/${MOCK_NOTE}`, title: "Error handling", score: 0.91, context: "Engineering conventions", line: 12, snippet: `12: ${MOCK_SNIPPET}` }];
			const searched = JSON.stringify(args.searches ?? args.query ?? "");
			return { ...text(`Found 1 result for ${searched}:\n\n#a1b2c3 ${MOCK_COLLECTION}/${MOCK_NOTE} (0.91)\n12: ${MOCK_SNIPPET}`), structuredContent: { results } };
		}
		case "get":
			return text(`1: # Error handling\n2:\n3: ${MOCK_SNIPPET}`);
		case "status": {
			const status = {
				totalDocuments: 3,
				needsEmbedding: 0,
				hasVectorIndex: true,
				pendingMetadata: 0,
				collections: [{ name: MOCK_COLLECTION, path: "/notes/field-guide", pattern: "**/*.md", documents: 3, lastUpdated: "2026-11-30T08:00:00.000Z", metadataKeyCount: 0, metadataKeys: [] }],
			};
			return { ...text(`QMD Index Status:\n  Total documents: 3\n  Needs embedding: 0\n  Vector index: yes\n  Collections: 1\n    - ${MOCK_COLLECTION}: /notes/field-guide (3 docs)`), structuredContent: status };
		}
		case "multi_get":
			return text("No files matched.");
		case "metadata":
			return { ...text("No metadata."), structuredContent: { keys: [], totalKeys: 0 } };
		default:
			return { ...text(`Unknown tool: ${name}`), isError: true };
	}
}

async function readBody(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of req) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf-8");
}

export class MockQmd {
	readonly requests: QmdRequest[] = [];
	private server: Server | undefined;
	private readonly allowedHosts: string[];
	port = 0;

	/** `allowedHosts`: what QMD_ALLOWED_HOSTS would hold. */
	constructor(options: { allowedHosts?: string[] } = {}) {
		this.allowedHosts = (options.allowedHosts ?? []).map((host) => host.toLowerCase());
	}

	/** Tool calls seen so far, by tool name. */
	toolCalls(name?: string): QmdRequest[] {
		return this.requests.filter((request) => request.rpcMethod === "tools/call" && (name === undefined || request.tool === name));
	}

	private screen(req: IncomingMessage): string | undefined {
		const origin = req.headers.origin;
		if (origin) {
			const hostname = hostnameOf(origin);
			if (!hostname || !isLoopback(hostname)) return `Origin not allowed: ${origin}`;
		}
		const host = req.headers.host;
		if (host) {
			const hostname = hostnameOf(host, "http://");
			const allowed = (hostname !== undefined && isLoopback(hostname)) || this.allowedHosts.includes(host.toLowerCase()) || (hostname !== undefined && this.allowedHosts.includes(hostname));
			if (!allowed) return `Host not allowed: ${host}`;
		}
		return undefined;
	}

	async start(host = "127.0.0.1"): Promise<number> {
		this.server = createServer(async (req, res) => {
			const path = new URL(req.url ?? "/", "http://mock").pathname;
			const record: QmdRequest = {
				httpMethod: req.method ?? "GET",
				path,
				rpcMethod: undefined,
				tool: undefined,
				args: undefined,
				origin: req.headers.origin,
				host: req.headers.host,
				status: 200,
			};
			this.requests.push(record);
			const answer = (status: number, body?: unknown) => {
				record.status = status;
				if (body === undefined) res.writeHead(status).end();
				else res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
			};

			const refused = this.screen(req);
			if (refused) return answer(403, { jsonrpc: "2.0", error: { code: -32003, message: `Forbidden: ${refused}` }, id: null });
			if (path === "/health" && req.method === "GET") return answer(200, { status: "ok", uptime: 1 });
			if (path !== "/mcp") return answer(404);
			if (req.method !== "POST") return answer(405);

			let message: { id?: unknown; method?: string; params?: Record<string, unknown> };
			try {
				message = JSON.parse(await readBody(req));
			} catch {
				return answer(400, { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null });
			}
			record.rpcMethod = message.method;
			// Notifications get no reply.
			if (message.id === undefined) return answer(202);
			const reply = (result: unknown) => answer(200, { jsonrpc: "2.0", id: message.id, result });
			switch (message.method) {
				case "initialize": {
					const requested = String(message.params?.protocolVersion ?? "");
					return reply({
						protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
						capabilities: { tools: { listChanged: false } },
						serverInfo: { name: "qmd", version: "2.9.0" },
						instructions: `QMD is your local search engine over 3 markdown documents.\n\nCollections (scope with \`collections\` parameter): ${MOCK_COLLECTION}`,
					});
				}
				case "ping":
					return reply({});
				case "tools/list":
					return reply({ tools: TOOLS });
				case "tools/call": {
					record.tool = String(message.params?.name ?? "");
					record.args = (message.params?.arguments as Record<string, unknown> | undefined) ?? {};
					return reply(toolResult(record.tool, record.args));
				}
				default:
					return answer(200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
			}
		});
		await new Promise<void>((resolve) => this.server!.listen(0, host, resolve));
		const address = this.server.address();
		this.port = typeof address === "object" && address ? address.port : 0;
		return this.port;
	}

	async stop(): Promise<void> {
		await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
	}
}
