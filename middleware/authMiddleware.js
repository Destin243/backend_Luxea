const jwt = require("jsonwebtoken");

const JWT_SECRET = process.env.JWT_SECRET;

// Refuser de démarrer si le secret n'est pas configuré.
if (!JWT_SECRET) {
  throw new Error(
    "Configuration invalide : JWT_SECRET est absent."
  );
}

const protegerRoute = (req, res, next) => {
  const authHeader = req.headers.authorization;

  // Vérifier la présence de l'en-tête.
  if (!authHeader) {
    return res.status(401).json({
      success: false,
      message: "Authentification requise."
    });
  }

  // Vérifier le format Bearer TOKEN.
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);

  if (!match) {
    return res.status(401).json({
      success: false,
      message: "Format d'authentification invalide."
    });
  }

  const token = match[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET, {
      algorithms: ["HS256"]
    });

    // Vérifier la structure du contenu du JWT.
    if (
      decoded === null ||
      typeof decoded !== "object" ||
      Array.isArray(decoded)
    ) {
      return res.status(401).json({
        success: false,
        message: "Jeton invalide."
      });
    }

    // Mettre l'identité vérifiée à disposition des routes.
    req.user = decoded;

    return next();

  } catch (error) {
    // Ne jamais enregistrer le jeton dans les journaux.
    if (error.name !== "TokenExpiredError" &&
        error.name !== "JsonWebTokenError" &&
        error.name !== "NotBeforeError") {
      console.error("Erreur interne de vérification JWT.");
    }

    return res.status(401).json({
      success: false,
      message: "Jeton invalide ou expiré."
    });
  }
};

module.exports = protegerRoute;