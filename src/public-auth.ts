import type { Env } from './env';
import { hasConfiguredSecret, timingSafeEqual, type AuthResult, type Role } from './auth';

const BEARER_RE = /^bearer\s+(\S+)\s*$/i;

export async function resolvePublicAuth(request: Request, env: Env): Promise<AuthResult> {
  
  
  const header = request.headers.get('authorization') ?? '';
  const token = BEARER_RE.exec(header)?.[1] ?? '';
  if (!token || !hasConfiguredSecret(env.MCP_TOKEN) || !(await timingSafeEqual(token, env.MCP_TOKEN))) {
    // The role is never used for an unauthenticated result (the caller gets 401);
    // it is the least-privileged role so the code reads safely.
    return { authenticated: false, role: 'readonly', actor: 'anonymous', authMode: 'none' };
  }

  // Writes are opt-in: only an explicit MCP_TOKEN_ROLE="default" serves write
  // tools. Unset, "readonly" or any other value serves read tools only.
  const role: Role =
    env.MCP_LOCKDOWN === 'true'
      ? 'lockdown'
      : env.MCP_TOKEN_ROLE === 'default'
        ? 'default'
        : 'readonly';

  return { authenticated: true, role, actor: 'mcp-token', principal: 'mcp-token', authMode: 'mcp-token' };
}
