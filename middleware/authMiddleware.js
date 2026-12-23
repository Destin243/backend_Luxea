const jwt = require("jsonwebtoken");
const {
  verifierSession,
  obtenirOuCreerSessionExistante,
  normaliserNomAppareil,
  normaliserPlateforme,
} = require("../services/securitySessions");

const JWT_SECRET = process.env.JWT_SECRET;

// Refuser de démarrer si le secret n'est pas configuré.
if (!JWT_SECRET) {
  throw new Error("Configuration invalide : JWT_SECRET est absent.");
}

const reconnaitrePlateforme = (userAgent = "") => {
  const agent = userAgent.toLowerCase();
  if (agent.includes("android")) return "android";
  if (agent.includes("iphone") || agent.includes("ipad")) return "ios";
  if (agent.includes("windows")) return "windows";
  if (agent.includes("mac os")) return "macos";
  if (agent.includes("linux")) return "linux";
  return "inconnue";
};

const protegerRoute = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({
      success: false,
      message: "Authentification requise.",
    });
  }

  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return res.status(401).json({
      success: false,
      message: "Format d'authentification invalide.",
    });
  }

  const token = match[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    });
    if (
      decoded === null ||
      typeof decoded !== "object" ||
      Array.isArray(decoded) ||
      !/^[1-9]\d*$/.test(String(decoded.id))
    ) {
      return res.status(401).json({
        success: false,
        message: "Jeton invalide.",
      });
    }

    const userAgent = req.get("user-agent") || null;
    let session;
    if (typeof decoded.sid === "string") {
      session = await verifierSession({
        sessionId: decoded.sid,
        userId: decoded.id,
      });
    } else if (Number.isInteger(decoded.exp)) {
      const platform = normaliserPlateforme(
        req.get("x-device-platform") || reconnaitrePlateforme(userAgent || "")
      );
      session = await obtenirOuCreerSessionExistante({
        userId: decoded.id,
        token,
        expiresAt: new Date(decoded.exp * 1000),
        deviceName: normaliserNomAppareil(
          req.get("x-device-name"),
          "Appareil déjà connecté"
        ),
        platform,
        ipAddress: req.ip || null,
        userAgent,
      });
    }

    if (!session) {
      return res.status(401).json({
        success: false,
        message: "Cette session a expiré ou a été révoquée. Reconnecte-toi.",
      });
    }

    req.user = decoded;
    req.sessionId = session.id;
    return next();
  } catch (error) {
    if (
      error.name === "TokenExpiredError" ||
      error.name === "JsonWebTokenError" ||
      error.name === "NotBeforeError"
    ) {
      return res.status(401).json({
        success: false,
        message: "Jeton invalide ou expiré.",
      });
    }
    console.error("Erreur interne de vérification de session.");
    return res.status(503).json({
      success: false,
      message: "Impossible de vérifier la session pour le moment.",
    });
  }
};

module.exports = protegerRoute;
