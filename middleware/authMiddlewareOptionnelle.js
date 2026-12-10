const protegerRoute = require("./authMiddleware");

// Laisse passer les visiteurs anonymes, mais valide les jetons fournis.
const protegerRouteOptionnelle = (req, res, next) => {
  if (!req.headers.authorization) {
    return next();
  }

  return protegerRoute(req, res, next);
};

module.exports = protegerRouteOptionnelle;
