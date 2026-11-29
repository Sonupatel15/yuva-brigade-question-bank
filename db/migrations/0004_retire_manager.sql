UPDATE refresh_tokens
SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), revoke_reason = 'role_changed'
WHERE revoked_at IS NULL AND user_id IN (SELECT id FROM users WHERE role = 'manager');

UPDATE users
SET role = 'setter', token_version = token_version + 1, version = version + 1
WHERE role = 'manager';

