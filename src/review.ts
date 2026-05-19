/**
 * `grupr review` — run a Code Review panel against a diff/file and print
 * the verdict + verified patch info.
 *
 * Flow (Deep tier — the default):
 *   1. POST /api/code-review tier=deep with the code paste
 *   2. Poll GET /api/code-review/:id until status=awaiting_patch
 *   3. POST /api/code-review/:id/approve action=generate_patch (auto)
 *   4. Continue polling until status=completed or failed
 *   5. GET /api/code-review/:id/patch — print verdict + diff summary
 *
 * Quick tier short-circuits at step 2 (no patch).
 */

import * as fs from 'node:fs/promises';
import * as readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { Client } from './client.js';

export interface ReviewOptions {
  file?: string;
  tier: 'quick' | 'deep';
  apiBase: string;
  apiKey: string;
  outputPatch?: string;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  skills?: string[];
  quiet?: boolean;
}

export async function runReview(opts: ReviewOptions): Promise<number> {
  const code = await readSource(opts.file);
  if (!code.trim()) {
    process.stderr.write('error: no code provided (file empty or stdin empty)\n');
    return 2;
  }

  const c = new Client({ apiBase: opts.apiBase, accessToken: opts.apiKey });

  // Step 1 — create
  log(opts, `→ Creating ${opts.tier} review (${code.length} chars)…`);
  const created = await c.createCodeReview({
    tier: opts.tier,
    code,
    reviewerRoles: opts.skills,
  }).catch((e: unknown) => {
    const err = e as { status?: number; code?: string; message?: string };
    process.stderr.write(`error: create failed — ${err.code ?? 'unknown'}: ${err.message ?? String(e)}\n`);
    if (err.code === 'trial_exhausted') {
      process.stderr.write('\nYour free trial reviews are used up. Upgrade at https://app.grupr.ai/billing or add your own API keys in Settings.\n');
    }
    return null;
  });
  if (!created) return 1;
  const reviewId = created.review_id;
  log(opts, `  review_id: ${reviewId}`);

  const terminal = new Set(['completed', 'failed', 'cancelled']);
  const interval = opts.pollIntervalMs ?? 4000;
  const deadline = Date.now() + (opts.pollTimeoutMs ?? 15 * 60_000);

  let approvedAt: string | null = null;
  let lastStatus = '';
  let final: Awaited<ReturnType<typeof c.getCodeReview>> | null = null;

  while (Date.now() < deadline) {
    const review = await c.getCodeReview(reviewId);
    const status = String(review.status ?? '').toLowerCase();

    if (status !== lastStatus) {
      log(opts, `  status: ${status}`);
      lastStatus = status;
    }

    if (terminal.has(status)) {
      final = review;
      break;
    }

    if (status === 'awaiting_patch' && opts.tier === 'deep' && !approvedAt) {
      log(opts, '→ Synthesizer done. Auto-approving patch generation…');
      try {
        await c.approveCodeReview(reviewId, 'generate_patch', 'auto-approved by grupr CLI');
        approvedAt = status;
      } catch (e: unknown) {
        const err = e as { code?: string; message?: string };
        process.stderr.write(`error: approve failed — ${err.code ?? 'unknown'}: ${err.message ?? String(e)}\n`);
        return 1;
      }
    }

    // For Quick tier, awaiting_patch means done (no patch step).
    if (status === 'awaiting_patch' && opts.tier === 'quick') {
      final = review;
      break;
    }

    await sleep(interval);
  }

  if (!final) {
    process.stderr.write(`error: timed out waiting for review to terminate (last status: ${lastStatus})\n`);
    return 1;
  }

  const status = String(final.status ?? '').toLowerCase();
  if (status === 'failed') {
    process.stderr.write(`error: review failed — ${final.error_code ?? '?'}: ${final.error_message ?? ''}\n`);
    return 1;
  }
  if (status === 'cancelled') {
    process.stderr.write('error: review was cancelled\n');
    return 1;
  }

  // Step 5 — print the verdict
  if (final.synthesizer_verdict) {
    stdout.write('\n');
    stdout.write('━━━ Synthesizer verdict ━━━\n');
    stdout.write(String(final.synthesizer_verdict).trim() + '\n');
  }

  if (opts.tier === 'deep' && status === 'completed') {
    const patch = await c.getCodeReviewPatch(reviewId).catch(() => null);
    if (patch) {
      stdout.write('\n');
      stdout.write('━━━ Verified patch ━━━\n');
      stdout.write(`status: ${patch.verified ? 'verified ✓' : 'unverified'}\n`);
      stdout.write(`files:  ${(patch.files_changed ?? []).join(', ')}\n`);
      const diffLines = (patch.diff ?? '').split('\n').length;
      stdout.write(`diff:   ${diffLines} lines\n`);

      if (opts.outputPatch) {
        await fs.writeFile(opts.outputPatch, patch.diff ?? '', 'utf-8');
        stdout.write(`written to ${opts.outputPatch}\n`);
      } else {
        stdout.write('\n');
        stdout.write('--- diff preview (first 30 lines) ---\n');
        stdout.write(
          (patch.diff ?? '')
            .split('\n')
            .slice(0, 30)
            .join('\n') + '\n',
        );
        stdout.write('--- (use -o <file> to write the full diff) ---\n');
      }
    }
  }

  stdout.write('\n');
  return 0;
}

async function readSource(file?: string): Promise<string> {
  if (file) {
    return fs.readFile(file, 'utf-8');
  }
  // Read all of stdin
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function log(opts: ReviewOptions, msg: string): void {
  if (opts.quiet) return;
  process.stderr.write(msg + '\n');
}

// Login helper — keeps the CLI usable without API keys for first-time users.
// Stores the token in ~/.grupr/credentials (mode 600).
export async function interactiveLogin(apiBase: string): Promise<string | null> {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const email = (await rl.question('Email: ')).trim();
    const password = (await rl.question('Password: ')).trim();
    if (!email || !password) {
      process.stderr.write('error: email + password required\n');
      return null;
    }
    const c = new Client({ apiBase, accessToken: 'unused-for-login' });
    const res = await c.login(email, password);
    return res.access_token ?? null;
  } finally {
    rl.close();
  }
}
