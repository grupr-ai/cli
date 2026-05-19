#!/usr/bin/env node
/**
 * grupr CLI entry point.
 *
 * Usage:
 *   grupr review [file] [--tier quick|deep] [--output patch.diff]
 *                 [--skills architect,security,…] [--quiet]
 *   grupr login
 *   grupr help
 *
 * Auth precedence:
 *   1. --api-key flag
 *   2. GRUPR_API_KEY env var
 *   3. ~/.grupr/credentials (created by `grupr login`)
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { runReview, interactiveLogin } from './review.js';

const HELP = `grupr — multi-LLM code review from your terminal

USAGE
  grupr review [file] [options]
  grupr login
  grupr help

REVIEW OPTIONS
  --tier <quick|deep>     Review tier. Default: deep.
  --output, -o <file>     Write the verified patch diff to <file>.
  --skills <list>         Comma-separated Skill IDs to run. Default: all 5
                          launch Skills (architect, security, performance,
                          maintainability, synthesizer).
  --api-base <url>        API base URL. Default: https://api.grupr.ai.
  --api-key <key>         Bearer token. Defaults to GRUPR_API_KEY env var
                          then ~/.grupr/credentials.
  --quiet, -q             Suppress progress output (stderr).

EXAMPLES
  # Review a diff file with the default 5-Skill panel, Deep tier:
  grupr review my-feature.diff

  # Quick tier only, no patch generation:
  grupr review my-feature.diff --tier quick

  # Pipe from stdin, write patch to file:
  git diff main..feature | grupr review --output verified.patch

  # First-time setup:
  grupr login

LEARN MORE
  Skills:        https://docs.grupr.ai/skills
  Open registry: https://github.com/grupr-ai/skills
  Pricing/free:  https://grupr.ai
`;

interface Args {
  command: string;
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { command: '', positional: [], flags: {} };
  const aliases: Record<string, string> = { o: 'output', q: 'quiet', h: 'help' };

  let i = 0;
  if (i < argv.length && !argv[i]!.startsWith('-')) {
    out.command = argv[i]!;
    i++;
  }

  for (; i < argv.length; i++) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      const key = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
      let val: string | boolean;
      if (eq !== -1) {
        val = tok.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) {
        val = argv[++i]!;
      } else {
        val = true;
      }
      out.flags[key] = val;
    } else if (tok.startsWith('-') && tok.length > 1) {
      const key = aliases[tok.slice(1)] ?? tok.slice(1);
      let val: string | boolean = true;
      if (i + 1 < argv.length && !argv[i + 1]!.startsWith('-')) {
        val = argv[++i]!;
      }
      out.flags[key] = val;
    } else {
      out.positional.push(tok);
    }
  }
  return out;
}

const CRED_DIR = path.join(os.homedir(), '.grupr');
const CRED_FILE = path.join(CRED_DIR, 'credentials');

async function readStoredCredential(): Promise<string | null> {
  try {
    const text = await fs.readFile(CRED_FILE, 'utf-8');
    return text.trim() || null;
  } catch {
    return null;
  }
}

async function writeStoredCredential(token: string): Promise<void> {
  await fs.mkdir(CRED_DIR, { recursive: true });
  await fs.writeFile(CRED_FILE, token, { encoding: 'utf-8', mode: 0o600 });
}

async function resolveApiKey(flag: string | boolean | undefined): Promise<string | null> {
  if (typeof flag === 'string' && flag.length > 0) return flag;
  if (process.env.GRUPR_API_KEY) return process.env.GRUPR_API_KEY;
  return readStoredCredential();
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);

  if (args.flags.help || args.command === 'help' || !args.command) {
    process.stdout.write(HELP);
    return 0;
  }

  if (args.command === 'version' || args.flags.version) {
    // Tiny inline — package.json import is awkward in pure ESM, hardcode.
    process.stdout.write('grupr 0.1.0\n');
    return 0;
  }

  const apiBase = (args.flags['api-base'] as string) || 'https://api.grupr.ai';

  if (args.command === 'login') {
    const token = await interactiveLogin(apiBase);
    if (!token) return 1;
    await writeStoredCredential(token);
    process.stdout.write(`saved credential to ${CRED_FILE}\n`);
    return 0;
  }

  if (args.command === 'review') {
    const apiKey = await resolveApiKey(args.flags['api-key']);
    if (!apiKey) {
      process.stderr.write(
        'error: no API key found.\n' +
          '  Set GRUPR_API_KEY, pass --api-key, or run `grupr login` first.\n',
      );
      return 2;
    }
    const tierRaw = (args.flags.tier as string) || 'deep';
    if (tierRaw !== 'quick' && tierRaw !== 'deep') {
      process.stderr.write(`error: --tier must be quick or deep (got "${tierRaw}")\n`);
      return 2;
    }
    const skillsRaw = args.flags.skills as string | undefined;
    return runReview({
      file: args.positional[0],
      tier: tierRaw,
      apiBase,
      apiKey,
      outputPatch: (args.flags.output as string) || undefined,
      skills: skillsRaw ? skillsRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      quiet: Boolean(args.flags.quiet),
    });
  }

  process.stderr.write(`unknown command: ${args.command}\n\n${HELP}`);
  return 2;
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    const e = err as { message?: string };
    process.stderr.write(`fatal: ${e.message ?? String(err)}\n`);
    process.exit(1);
  });
