# API LubConnect

## Connexion

L’URL de base est configurée par l’application cliente. Le serveur utilise le port `3000` par défaut. Les routes métier sont préfixées par `/api`.

Les routes protégées demandent un jeton JWT dans l’en-tête :

```http
Authorization: Bearer <token>
```

Le jeton renvoyé par `/api/auth/login` expire après 7 jours. La plupart des routes acceptent du JSON (`Content-Type: application/json`). Les réponses d’erreur ont généralement la forme `{ "success": false, "message": "..." }`.

Une limite globale de 200 requêtes par adresse IP s’applique sur 15 minutes aux routes `/api`. La demande de code SMS est limitée à 4 requêtes par heure; la vérification et la réinitialisation sont limitées à 8 requêtes par 15 minutes.

## Authentification — `/api/auth`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `POST /register` | Non | `nom`, `prenom`, `date_naissance`, `mot_de_passe`; `telephone` et `email` sont facultatifs | `201`, `user` |
| `POST /login` | Non | `identifiant` (téléphone ou email), `mot_de_passe` | `200`, `token`, `user` |
| `GET /moi` | Oui | Aucun | `200`, `user` |
| `POST /forgot-password` | Non | `identifiant` (téléphone ou email) | `202`; `503` si l’envoi SMS n’est pas configuré |
| `POST /verify-reset-code` | Non | `identifiant`, `code` à 6 chiffres | `200` si le code est valide |
| `POST /reset-password` | Non | `identifiant`, `code`, `nouveau_mot_de_passe` | `200` si le mot de passe est réinitialisé |

Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace. Pour l’inscription, un numéro fourni doit être au format international, par exemple `+243...`.

## Boutique — `/api/seller`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `POST /` | Oui | `nom_boutique`, `categorie`, `localisation`; optionnels : `description`, `telephone`, `logo_url` | `201`, `boutique` |
| `GET /me` | Oui | Aucun | `200`, `estVendeur`, `boutique` (ou `null`) |
| `POST /me/profile-images/presigned-urls` | Oui, vendeur | `images`: `{ "type": "profile" ou "cover", "contentType": "image/jpeg" }` | `200`, `urls` temporaires de transfert vers R2 |
| `PUT /me/profile-images` | Oui, vendeur | `images`: `{ "type": "profile" ou "cover", "key": "..." }` | `200`, URL des photos enregistrées |
| `GET /:userId` | Non | Aucun | `200`, vitrine publique avec les URL de photos |
| `GET /:userId/products` | Non | Aucun | `200`, produits du vendeur avec images et soutiens |

`GET /me` renvoie désormais aussi `profile_photo_url` et `cover_photo_url`. Les migrations créent `seller_profile_media` pour enregistrer ces URL par boutique.

Pour envoyer les photos de la vitrine, l’application demande d’abord les URL temporaires avec `POST /me/profile-images/presigned-urls`. Elle envoie ensuite chaque fichier avec `PUT` vers l’URL correspondante en indiquant le `Content-Type` fourni. Enfin, elle envoie les `type` et `key` reçus dans `PUT /me/profile-images`. Les formats acceptés sont JPEG, PNG et WebP, jusqu’à 10 Mo par photo. Les clés sont limitées au dossier de l’utilisateur connecté et l’API vérifie les objets dans R2 avant d’enregistrer leurs URL.

## Publications — `/api/products`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `GET /` | Non | Aucun | `200`, tableau `products` |
| `POST /presigned-urls` | Oui, vendeur | `images`: tableau d’objets `{ "contentType": "image/jpeg" }` | `200`, tableau `urls` avec `key`, `uploadUrl`, `contentType` |
| `POST /finaliser` | Oui, vendeur | `description`, `imageKeys` (clés renvoyées par la route précédente) | `201`, `product`, `images` |
| `POST /:id/soutien` | Oui | Aucun | `200`, `soutiens`, `aSoutenu`; cette action ajoute ou retire le soutien |
| `GET /:id/commentaires` | Non | Aucun | `200`, tableau `commentaires` |
| `POST /:id/commentaires` | Oui | `commentaire` | `201`, `comment`, nombre `commentaires` |

### Publier des photos avec R2

1. Appeler `POST /api/products/presigned-urls` avec les types MIME des photos. Les formats acceptés sont JPEG, PNG et WebP, avec 10 photos maximum.
2. Pour chaque élément de `urls`, envoyer les octets de la photo directement à `uploadUrl` avec la méthode `PUT` et le même en-tête `Content-Type` que celui renvoyé. Cette requête va directement vers R2, pas vers l’API LubConnect. Le lien expire après 5 minutes.
3. Appeler `POST /api/products/finaliser` avec la description et les `key` de chaque photo transférée.

Exemple de corps pour demander les liens :

```json
{
  "images": [
    { "contentType": "image/jpeg" },
    { "contentType": "image/webp" }
  ]
}
```

La publication exige un profil vendeur. La route multipart `POST /api/products` n’est plus disponible.

## Messages — `/api/messages`

Toutes ces routes demandent un jeton JWT.

| Méthode et route | Corps de la requête | Réponse nominale |
|---|---|---|
| `GET /` | Aucun | `200`, tableau `conversations` |
| `POST /conversation` | `autreUserId` | `200` si la conversation existe déjà, sinon `201`; renvoie `conversationId` et `nouvelle` |
| `GET /conversation/:conversationId` | Aucun | `200`, tableau `messages` |
| `POST /conversation/:conversationId` | `contenu` | `201`, `message` |

Seuls les participants peuvent lire ou envoyer des messages dans une conversation. Lire les messages marque les messages reçus comme lus.

## Routes de diagnostic

- `GET /` répond que le serveur est en ligne.
- En dehors de `NODE_ENV=production`, `GET /test-db` vérifie la connexion PostgreSQL et `GET /api/test-protected` vérifie l’authentification.
- Si `SERVE_LOCAL_UPLOADS=true`, les fichiers locaux sont accessibles sous `/uploads/*`.
