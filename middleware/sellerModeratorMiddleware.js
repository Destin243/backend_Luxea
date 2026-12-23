// Administrators are explicitly allow-listed by database user ID.
const idsAutorises = () => new Set(
  (process.env.SELLER_MODERATOR_USER_IDS || "")
    .split(",")
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isSafeInteger(value) && value > 0),
);

module.exports = (req, res, next) => {
  const userId = Number(req.user?.id);
  if (!Number.isSafeInteger(userId) || !idsAutorises().has(userId)) {
    return res.status(403).json({ success: false, message: "Accès réservé à l’équipe de modération." });
  }
  next();
};
