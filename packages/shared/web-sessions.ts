// A product may revoke only the sign-in that issued its own host-bound
// cookie. The database removes all children of that sign-in atomically.
// Unlinked sessions (including pre-migration cookies) revoke only themselves.
export function revokeBrowserSession(db: D1Database, digest: string, audience: string) {
  return db.prepare(
    `DELETE FROM sessions WHERE digest=(
       SELECT coalesce(web.portal_digest,personal.portal_digest,s.digest)
       FROM sessions s
       LEFT JOIN suite_web_session_origins web ON web.digest=s.digest
       LEFT JOIN suite_budget_session_origins personal ON personal.digest=s.digest
       WHERE s.digest=? AND s.audience=?
     )`,
  ).bind(digest, audience);
}
