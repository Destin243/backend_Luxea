const crypto = require("crypto");
const pool = require("../config/database");
const { alerterSecurite } = require('./securityAlerts');

const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

const texteCourt = (value, fallback, max = 120) =>
  typeof value === "string" && value.trim()
    ? value.trim().slice(0, max)
    : fallback;

const journaliserEvenementSecurite = async ({
  userId,
  sessionId = null,
  eventType,
  metadata = {},
  ipAddress = null,
  userAgent = null,
  db = pool,
}) => {
  await db.query(
    "INSERT INTO security_events " +
      "(user_id, session_id, event_type, metadata, ip_address, user_agent) " +
      "VALUES ($1, $2, $3, $4::jsonb, $5, $6)",
    [userId, sessionId, eventType, JSON.stringify(metadata), ipAddress, userAgent]
  );
};

const creerSession = async ({
  userId,
  sessionId,
  token,
  expiresAt,
  deviceName,
  platform,
  ipAddress,
  userAgent,
}) => {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const appareilConnu = await db.query(
      "SELECT EXISTS (" +
        "SELECT 1 FROM user_sessions " +
        "WHERE user_id = $1 AND platform = $2 AND device_name = $3" +
      ") AS connu",
      [userId, platform, deviceName]
    );

    await db.query(
      "INSERT INTO user_sessions " +
        "(id, user_id, token_hash, device_name, platform, user_agent, " +
        "ip_address, expires_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
      [
        sessionId,
        userId,
        hashToken(token),
        deviceName,
        platform,
        userAgent,
        ipAddress,
        expiresAt,
      ]
    );

    await journaliserEvenementSecurite({
      userId,
      sessionId,
      eventType: "login_success",
      metadata: { platform, device_name: deviceName },
      ipAddress,
      userAgent,
      db,
    });
    if (!appareilConnu.rows[0]?.connu) {
      await journaliserEvenementSecurite({
        userId,
        sessionId,
        eventType: "new_device",
        metadata: { platform, device_name: deviceName },
        ipAddress,
        userAgent,
        db,
      });
    }

    await db.query("COMMIT");
    await alerterSecurite({ userId, setting: 'new_login', eventType: 'login_success', entityId: null });
    if (!appareilConnu.rows[0]?.connu) await alerterSecurite({ userId, setting: 'new_device', eventType: 'new_device', entityId: null });
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
};

const verifierSession = async ({ sessionId, userId }) => {
  const result = await pool.query(
    "SELECT id, user_id, device_name, platform, created_at, last_activity_at, " +
      "expires_at, revoked_at FROM user_sessions " +
      "WHERE id = $1 AND user_id = $2 " +
      "AND revoked_at IS NULL AND expires_at > NOW()",
    [sessionId, userId]
  );
  const session = result.rows[0];
  if (!session) return null;

  await pool.query(
    "UPDATE user_sessions SET last_activity_at = NOW() " +
      "WHERE id = $1 AND last_activity_at < NOW() - INTERVAL '2 minutes'",
    [sessionId]
  );
  return session;
};

const obtenirOuCreerSessionExistante = async ({
  userId,
  token,
  expiresAt,
  deviceName,
  platform,
  ipAddress,
  userAgent,
}) => {
  const tokenHash = hashToken(token);
  const existante = await pool.query(
    "SELECT id, user_id, revoked_at, expires_at FROM user_sessions WHERE token_hash = $1",
    [tokenHash]
  );
  if (existante.rows[0]) {
    const session = existante.rows[0];
    if (
      String(session.user_id) !== String(userId) ||
      session.revoked_at ||
      new Date(session.expires_at).getTime() <= Date.now()
    ) {
      return null;
    }
    await pool.query(
      "UPDATE user_sessions SET last_activity_at = NOW() " +
        "WHERE id = $1 AND last_activity_at < NOW() - INTERVAL '2 minutes'",
      [session.id]
    );
    return session;
  }

  const sessionId = crypto.randomUUID();
  try {
    await pool.query(
      "INSERT INTO user_sessions " +
        "(id, user_id, token_hash, device_name, platform, user_agent, ip_address, expires_at) " +
        "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
        "ON CONFLICT (token_hash) DO NOTHING",
      [
        sessionId,
        userId,
        tokenHash,
        deviceName,
        platform,
        userAgent,
        ipAddress,
        expiresAt,
      ]
    );
  } catch (error) {
    if (error.code !== "23505") throw error;
  }

  const creee = await pool.query(
    "SELECT id, user_id, revoked_at, expires_at FROM user_sessions WHERE token_hash = $1",
    [tokenHash]
  );
  const session = creee.rows[0];
  if (
    !session ||
    String(session.user_id) !== String(userId) ||
    session.revoked_at ||
    new Date(session.expires_at).getTime() <= Date.now()
  ) {
    return null;
  }
  await journaliserEvenementSecurite({
    userId,
    sessionId: session.id,
    eventType: "session_migrated",
    metadata: { platform, device_name: deviceName },
    ipAddress,
    userAgent,
  });
  return session;
};

const normaliserNomAppareil = (value, fallback) =>
  texteCourt(value, fallback, 120);

const normaliserPlateforme = (value) =>
  texteCourt(value, "inconnue", 40).toLowerCase();

module.exports = {
  hashToken,
  creerSession,
  verifierSession,
  obtenirOuCreerSessionExistante,
  journaliserEvenementSecurite,
  normaliserNomAppareil,
  normaliserPlateforme,
};
