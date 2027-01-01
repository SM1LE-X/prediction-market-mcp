import { logger } from "./logger.js";

export interface HttpClientOptions {
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}

export class HttpError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string,
    public readonly body?: string
  ) {
    super(message);
    this.name = "HttpError";
  }
}

const DEFAULT_USER_AGENT = "prediction-market-mcp/1.0.0 (+https://github.com/SM1LE-X/prediction-market-mcp)";

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 408 || (status >= 500 && status <= 599);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class ResilientHttpClient {
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.baseDelayMs = options.baseDelayMs ?? 250;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  async getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const response = await this.fetchImpl(url, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "User-Agent": this.userAgent,
            ...headers,
          },
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (response.ok) {
          return (await response.json()) as T;
        }

        const bodyText = await response.text().catch(() => "");
        const err = new HttpError(
          `HTTP ${response.status} from ${url}`,
          response.status,
          url,
          bodyText.slice(0, 400)
        );

        if (!isRetryableStatus(response.status) || attempt === this.maxRetries) {
          throw err;
        }

        lastError = err;
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
        const jitter = Math.random() * this.baseDelayMs;
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.min(retryAfterSec * 1000, 5000)
          : this.baseDelayMs * Math.pow(2, attempt) + jitter;

        logger.warn("http_retry", { url, status: response.status, attempt: attempt + 1, delayMs: Math.round(delayMs) });
        await sleep(delayMs);
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof HttpError && !isRetryableStatus(err.status)) {
          throw err;
        }
        lastError = err;
        if (attempt === this.maxRetries) {
          throw err;
        }
        const jitter = Math.random() * this.baseDelayMs;
        const delayMs = this.baseDelayMs * Math.pow(2, attempt) + jitter;
        logger.warn("http_retry_error", {
          url,
          attempt: attempt + 1,
          delayMs: Math.round(delayMs),
          error: err instanceof Error ? err.message : String(err),
        });
        await sleep(delayMs);
      }
    }

    throw lastError instanceof Error ? lastError : new Error(`Request failed for ${url}`);
  }
}
