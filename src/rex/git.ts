import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import type { GitLocation } from "../core/types.js";

const execFileAsync = promisify(execFile);

interface CacheEntry {
  value: GitLocation | null;
  expiresAt: number;
}

const DEFAULT_TTL_MS = 8000;

export class GitInfoResolver {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<GitLocation | null>>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_TTL_MS) {
    this.ttlMs = ttlMs;
  }

  async resolve(cwd: string | null): Promise<GitLocation | null> {
    if (!cwd) return null;
    const now = Date.now();
    const cached = this.cache.get(cwd);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const existing = this.inflight.get(cwd);
    if (existing) {
      return existing;
    }

    const promise = this.queryGit(cwd)
      .then((value) => {
        this.cache.set(cwd, { value, expiresAt: Date.now() + this.ttlMs });
        this.inflight.delete(cwd);
        return value;
      })
      .catch(() => {
        this.cache.set(cwd, { value: null, expiresAt: Date.now() + this.ttlMs });
        this.inflight.delete(cwd);
        return null;
      });

    this.inflight.set(cwd, promise);
    return promise;
  }

  invalidate(cwd?: string): void {
    if (cwd) {
      this.cache.delete(cwd);
    } else {
      this.cache.clear();
    }
  }

  private async queryGit(cwd: string): Promise<GitLocation | null> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        [
          "-C",
          cwd,
          "rev-parse",
          "--show-toplevel",
          "--abbrev-ref",
          "HEAD",
          "--git-dir",
          "--git-common-dir",
        ],
        { timeout: 1500, maxBuffer: 64 * 1024 },
      );

      const lines = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 0);
      if (lines.length < 4) return null;

      const repoRoot = lines[0]!;
      let branch = lines[1]!;
      const gitDir = path.resolve(cwd, lines[2]!);
      const commonDir = path.resolve(cwd, lines[3]!);
      const isWorktree = gitDir !== commonDir;

      if (branch === "HEAD") {
        // Detached HEAD — get short hash
        try {
          const { stdout: hashOut } = await execFileAsync(
            "git",
            ["-C", cwd, "rev-parse", "--short", "HEAD"],
            { timeout: 1000 },
          );
          branch = `@${hashOut.trim()}`;
        } catch {
          branch = "detached";
        }
      }

      let dirtyCount = 0;
      try {
        const { stdout: statusOut } = await execFileAsync(
          "git",
          ["-C", cwd, "status", "--porcelain=v1", "-uno"],
          { timeout: 1500, maxBuffer: 256 * 1024 },
        );
        if (statusOut.trim().length > 0) {
          dirtyCount = statusOut.trimEnd().split(/\r?\n/).length;
        }
      } catch {
        dirtyCount = 0;
      }

      const repoName = path.basename(repoRoot) || repoRoot;
      return {
        repoRoot,
        repoName,
        branch,
        isWorktree,
        dirtyCount,
      };
    } catch {
      return null;
    }
  }
}

export function formatShortPath(cwd: string | null, homeDir?: string): string {
  if (!cwd) return "-";
  const home = homeDir ?? process.env.HOME ?? "";
  let p = cwd;
  if (home && (p === home || p.startsWith(home + "/"))) {
    p = "~" + p.slice(home.length);
  }
  const parts = p.split("/").filter((seg) => seg.length > 0);
  if (parts.length <= 3) return p;
  if (p.startsWith("~")) {
    return `~/…/${parts.slice(-2).join("/")}`;
  }
  return `…/${parts.slice(-2).join("/")}`;
}

export function normalizeFileUrlPwd(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  if (raw.startsWith("file://")) {
    const stripped = raw.replace(/^file:\/\/[^/]*/, "");
    try {
      return decodeURIComponent(stripped) || null;
    } catch {
      return stripped || null;
    }
  }
  return raw;
}
