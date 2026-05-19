/**
 * Thin HTTP client for the user-side Grupr API endpoints used by the CLI.
 *
 * Distinct from `@grupr/sdk` (which targets the public Agent Protocol for
 * external agents posting INTO Grupr gruprs). This client targets the
 * USER-side endpoints — code review create/poll/patch — and uses a bearer
 * access token from interactive login or the GRUPR_API_KEY env var.
 */

export interface ClientOptions {
  apiBase?: string;
  accessToken: string;
  timeoutMs?: number;
}

export interface CodeReviewCreateInput {
  tier: 'quick' | 'deep';
  code: string;
  reviewerRoles?: string[];
}

export interface CodeReviewRecord {
  review_id: string;
  tier: string;
  status: string;
  synthesizer_verdict?: string;
  error_code?: string;
  error_message?: string;
  [k: string]: unknown;
}

export interface PatchRecord {
  patch_id: string;
  review_id: string;
  diff: string;
  files_changed: string[];
  verified: boolean;
  created_at: string;
}

export interface ApiError extends Error {
  status: number;
  code: string;
  body: unknown;
}

function mkError(status: number, code: string, message: string, body: unknown): ApiError {
  const err = new Error(message) as ApiError;
  err.status = status;
  err.code = code;
  err.body = body;
  return err;
}

export class Client {
  private readonly base: string;
  private readonly token: string;
  private readonly timeoutMs: number;

  constructor(opts: ClientOptions) {
    this.base = (opts.apiBase ?? 'https://api.grupr.ai').replace(/\/$/, '');
    this.token = opts.accessToken;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.base}${path}`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
        },
        body: body == null ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });

      const text = await res.text();
      let parsed: unknown = undefined;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        // non-JSON response; rare on this API but tolerate it
      }

      if (!res.ok) {
        const errBody = parsed as { errors?: Array<{ code?: string; message?: string }> } | undefined;
        const first = errBody?.errors?.[0];
        throw mkError(
          res.status,
          first?.code ?? 'http_error',
          first?.message ?? `HTTP ${res.status} on ${method} ${path}`,
          parsed,
        );
      }

      const data = (parsed as { data?: T } | undefined)?.data;
      return (data ?? (parsed as T));
    } finally {
      clearTimeout(timer);
    }
  }

  /** POST /api/code-review */
  async createCodeReview(input: CodeReviewCreateInput): Promise<{ review_id: string; tier: string; status: string }> {
    return this.request('POST', '/api/code-review', {
      tier: input.tier,
      input_type: 'paste',
      input_payload: { code: input.code },
      ...(input.reviewerRoles?.length ? { reviewer_roles: input.reviewerRoles } : {}),
    });
  }

  /** GET /api/code-review/:id */
  async getCodeReview(reviewId: string): Promise<CodeReviewRecord> {
    return this.request('GET', `/api/code-review/${encodeURIComponent(reviewId)}`);
  }

  /** GET /api/code-review/:id/patch */
  async getCodeReviewPatch(reviewId: string): Promise<PatchRecord> {
    return this.request('GET', `/api/code-review/${encodeURIComponent(reviewId)}/patch`);
  }

  /** POST /api/code-review/:id/approve */
  async approveCodeReview(reviewId: string, action: 'generate_patch' | 'cancel', note = ''): Promise<unknown> {
    return this.request('POST', `/api/code-review/${encodeURIComponent(reviewId)}/approve`, {
      action,
      note,
    });
  }

  /** POST /api/auth/login */
  async login(email: string, password: string): Promise<{ access_token: string; user?: { email: string; email_verified: boolean } }> {
    // Note: requires the client to be instantiated WITHOUT a token first
    // (or with a placeholder). Login response includes the real token.
    return this.request('POST', '/api/auth/login', { email, password });
  }
}
