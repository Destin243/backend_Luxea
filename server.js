require("dotenv").config();

const express = require("express");
const http = require("http");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const path = require("path");

const pool = require("./config/database");
const lancerMigrations = require("./services/migrationRunner");

const authRoutes = require("./routes/authRoutes");
const protegerRoute = require("./middleware/authMiddleware");
const sellerRoutes = require("./routes/sellerRoutes");
const productRoutes = require("./routes/productRoutes");
const messageRoutes = require("./routes/messageRoutes");
const privacyRoutes = require("./routes/privacyRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const supportRoutes = require('./routes/supportRoutes');
const legalRoutes = require('./routes/legalRoutes');
const { nettoyerUploadsExpires } = require("./services/sellerOnboarding");
const { supprimerComptesExpires } = require('./controllers/accountLifecycleController');
const { attacherMessageRealtime } = require('./services/messageRealtime');

const app = express();

const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || "development";

app.disable("x-powered-by");

// En-têtes HTTP de sécurité.
app.use(helmet());

// Limiter la taille des requêtes JSON.
app.use(express.json({
  limit: "1mb"
}));

// Limiter les tentatives répétées sur l'API.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 200,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Trop de requêtes. Réessaie plus tard."
  }
});

app.use("/api", apiLimiter);

// Ne publier les fichiers locaux que si nécessaire.
// Si les images sont toutes stockées sur R2,
// cette route peut être supprimée.
if (process.env.SERVE_LOCAL_UPLOADS === "true") {
  app.use(
    "/uploads",
    express.static(path.join(__dirname, "uploads"), {
      dotfiles: "deny",
      index: false,
      fallthrough: false
    })
  );
}

// Routes de l'application.
app.use("/api/auth", authRoutes);
app.use("/api/seller", sellerRoutes);
app.use("/api/products", productRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/privacy", privacyRoutes);
app.use("/api/notifications", notificationRoutes);
app.use('/api/support', supportRoutes);
app.use('/api/legal', legalRoutes);

// Route publique de santé.
app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Serveur en ligne"
  });
});

// Routes de diagnostic disponibles uniquement en développement.
if (NODE_ENV !== "production") {
  app.get("/test-db", async (req, res, next) => {
    try {
      const result = await pool.query("SELECT NOW()");

      res.json({
        success: true,
        message: "PostgreSQL connecté",
        time: result.rows[0].now
      });
    } catch (error) {
      next(error);
    }
  });

  app.get(
    "/api/test-protected",
    protegerRoute,
    (req, res) => {
      res.json({
        success: true,
        message: "Tu es authentifié"
      });
    }
  );
}

// Route inexistante.
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Ressource introuvable"
  });
});

// Gestionnaire central des erreurs.
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  // Les détails restent dans les journaux du serveur.
  console.error("Erreur serveur :", err);

  res.status(err.status >= 400 && err.status < 600
    ? err.status
    : 500
  ).json({
    success: false,
    message: "Une erreur est survenue."
  });
});

// Appliquer les migrations avant d’accepter les requêtes.
const demarrerServeur = async () => {
  try {
    await lancerMigrations(pool);
    const nettoyageOnboarding = setInterval(() => {
      nettoyerUploadsExpires().catch((error) => {
        console.error("Nettoyage des images temporaires vendeur échoué :", error.message);
      });
    }, 60 * 60 * 1000);
    nettoyageOnboarding.unref();
    nettoyerUploadsExpires().catch((error) => {
      console.error("Nettoyage des images temporaires vendeur échoué :", error.message);
    });
    const nettoyageComptes = setInterval(() => {
      supprimerComptesExpires().catch((error) => console.error('Suppression programmée de comptes échouée :', error.message));
    }, 60 * 60 * 1000);
    nettoyageComptes.unref();
    supprimerComptesExpires().catch((error) => console.error('Suppression programmée de comptes échouée :', error.message));
    const serveurHttp = http.createServer(app);
    attacherMessageRealtime(serveurHttp);
    serveurHttp.listen(PORT, () => {
      console.log(`Serveur démarré sur le port ${PORT} (${NODE_ENV})`);
    });
  } catch (error) {
    console.error("Démarrage annulé : les migrations n’ont pas abouti.", error);
    await pool.end().catch(() => {});
    process.exitCode = 1;
  }
};

demarrerServeur();
