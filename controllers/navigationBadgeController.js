const pool = require('../config/database');

const lireCurseur = (req, res) => {
  const apres = req.query.after;
  const apresId = req.query.after_id;
  if (apres === undefined && apresId === undefined) return null;
  if (typeof apres !== 'string' || typeof apresId !== 'string') {
    res.status(400).json({ success: false, message: 'Curseur de publications invalide.' });
    return undefined;
  }
  const date = new Date(apres);
  if (!Number.isFinite(date.getTime()) || !/^(0|[1-9]\d*)$/.test(apresId) || !Number.isSafeInteger(Number(apresId))) {
    res.status(400).json({ success: false, message: 'Curseur de publications invalide.' });
    return undefined;
  }
  return { date: date.toISOString(), id: Number(apresId) };
};

exports.lireBadgesNavigation = async (req, res, next) => {
  const userId = Number(req.user?.id);
  if (!Number.isSafeInteger(userId) || userId < 1) {
    return res.status(401).json({ success: false, message: 'Authentification invalide.' });
  }
  const curseur = lireCurseur(req, res);
  if (curseur === undefined) return;

  try {
    const requetes = [
      pool.query(
        `SELECT COUNT(*)::int AS unread_messages
         FROM messages m
         INNER JOIN conversations c ON c.id = m.conversation_id
         WHERE (c.user1_id = $1 OR c.user2_id = $1)
           AND m.sender_id <> $1
           AND m.lu = FALSE
           AND NOT EXISTS (
             SELECT 1 FROM blocked_users b
             WHERE (b.blocker_user_id = $1 AND b.blocked_user_id =
                    CASE WHEN c.user1_id = $1 THEN c.user2_id ELSE c.user1_id END)
                OR (b.blocker_user_id =
                    CASE WHEN c.user1_id = $1 THEN c.user2_id ELSE c.user1_id END
                    AND b.blocked_user_id = $1)
           )`,
        [userId]
      ),
      pool.query(
        `SELECT p.id, p.created_at
         FROM products p
         INNER JOIN seller_profiles s ON s.user_id = p.user_id
         ORDER BY p.created_at DESC, p.id DESC
         LIMIT 1`
      ),
    ];
    if (curseur) {
      requetes.push(
        pool.query(
          `SELECT COUNT(*)::int AS new_publications
           FROM products p
           INNER JOIN seller_profiles s ON s.user_id = p.user_id
           WHERE p.user_id <> $1
             AND (p.created_at, p.id) > ($2::timestamptz, $3::bigint)`,
          [userId, curseur.date, curseur.id]
        )
      );
    }
    const [messages, dernieres, nouvelles] = await Promise.all(requetes);
    return res.status(200).json({
      success: true,
      unread_messages: messages.rows[0]?.unread_messages ?? 0,
      new_publications: curseur ? nouvelles.rows[0]?.new_publications ?? 0 : 0,
      latest_publication: dernieres.rows[0] ?? null,
    });
  } catch (error) {
    return next(error);
  }
};
