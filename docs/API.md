# API LubConnect

## Connexion

L’URL de base de l’API en production est [`https://luxea-api-0pi2.onrender.com`](https://luxea-api-0pi2.onrender.com). Les routes métier sont préfixées par `/api` (par exemple `https://luxea-api-0pi2.onrender.com/api/auth/login`). En développement, le serveur utilise le port `3000` par défaut.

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
| `GET /moi` | Oui | Aucun | `200`, `user` (avec `profile_photo_url` et `quartier`) |
| `PUT /moi/quartier` | Oui | `quartier` (texte jusqu’à 160 caractères; vide pour effacer) | `200`, quartier enregistré |
| `POST /moi/photo/presigned-url` | Oui | `contentType` (`image/jpeg`, `image/png` ou `image/webp`) | `200`, `key` et URL temporaire R2 |
| `PUT /moi/photo` | Oui | `key` renvoyée par la route précédente | `200`, `profile_photo_url` enregistrée |
| `GET /moi/photo` | Oui | Aucun | `200`, `profile_photo_url` (ou `null`) |
| `POST /forgot-password` | Non | `identifiant` (téléphone ou email) | `202`; `503` si l’envoi SMS n’est pas configuré |
| `POST /verify-reset-code` | Non | `identifiant`, `code` à 6 chiffres | `200` si le code est valide |
| `POST /reset-password` | Non | `identifiant`, `code`, `nouveau_mot_de_passe` | `200` si le mot de passe est réinitialisé |

Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace. Pour l’inscription, un numéro fourni doit être au format international, par exemple `+243...`.

### Photo de profil

1. Demander un lien d'envoi avec `POST /api/auth/moi/photo/presigned-url` et le type MIME.
2. Envoyer les octets de l'image en `PUT` vers `uploadUrl` avec le `Content-Type` indiqué.
3. Enregistrer la clé avec `PUT /api/auth/moi/photo`. L'API vérifie l'objet dans R2 avant de l'associer au compte. JPEG, PNG et WebP sont acceptés jusqu'à 10 Mo.
4. Récupérer l'URL avec `GET /api/auth/moi/photo` ou directement dans la réponse de `GET /api/auth/moi`. Pour l’inscription, un numéro fourni doit être au format international, par exemple `+243...`.

## Boutique — `/api/seller`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `POST /` | Oui | `nom_boutique`, `localisation`; optionnels : `categorie`, `quartier`, `description`, `telephone`, `logo_url` | `201`, `boutique` |
| `GET /me` | Oui | Aucun | `200`, `estVendeur`, `boutique` (ou `null`), compteurs de produits et de suivis |
| `PATCH /me/profile` | Oui, propriétaire | Champs parmi `nom_boutique`, `categorie`, `localisation`, `telephone`, `description` | `200`, boutique mise à jour |
| `PATCH /me/directory-profile` | Oui, vendeur | `categorie` et/ou `quartier` (facultatifs; `null` ou vide efface le champ) | `200`, boutique mise à jour |
| `GET /directory` | Oui | `q`, `categorie` (`Mode`, `Tech`, `Beauté`, `Maison`, `Alimentation`, `Sport`, `Accessoires`, `Autres`), `verifie=true`, `localisation` (ou `quartier`), `tri` (`recent`, `nouveau`, `tendance`), `limit` (1–30), `offset` | `200`, boutiques avec couverture, miniatures, compteurs et statut de suivi, `has_more` |
| `GET /discovery/campaigns` | Oui | `limit` (1–10) | `200`, campagnes actives et leurs boutiques |
| `POST /me/profile-images/presigned-urls` | Oui, vendeur | `images`: `{ "type": "profile" ou "cover", "contentType": "image/jpeg" }` | `200`, `urls` temporaires de transfert vers R2 |
| `PUT /me/profile-images` | Oui, vendeur | `images`: `{ "type": "profile" ou "cover", "key": "..." }` | `200`, URL des photos enregistrées |
| `GET /:userId` | Non | Aucun | `200`, vitrine publique avec compteurs et URL de photos |
| `GET /:userId/reviews` | Non | `limit` (1–50), `offset` | `200`, `note_moyenne`, `nombre_avis`, `avis` |
| `GET /:userId/photos` | Non | Aucun | `200`, toutes les photos publiées, avec `total_photos` et `total_publications` |
| `GET /following` | Oui | Aucun | `200`, `vendeur_ids` et fiches `vendeurs` suivies; chaque fiche inclut `latest_product_at`, `new_products_count` et `has_new_posts` |
| `POST /following/:userId/seen` | Oui, doit suivre la boutique | Aucun | `200`, date de dernière consultation enregistrée |
| `GET /:userId/follow` | Oui | Aucun | `200`, `following` et `followers_count` |
| `PUT /:userId/follow` | Oui | Aucun | `200`, suit le vendeur |
| `DELETE /:userId/follow` | Oui | Aucun | `200`, arrête le suivi |
| `GET /:userId/products` | Non | Aucun | `200`, produits du vendeur avec images et soutiens |

`GET /me` renvoie désormais aussi `profile_photo_url` et `cover_photo_url`. Les migrations créent `seller_profile_media` pour enregistrer ces URL par boutique. `GET /:userId/photos` renvoie les images de toutes les publications, triées des plus récentes aux plus anciennes, puis par position dans chaque publication.

Pour envoyer les photos de la vitrine, l’application demande d’abord les URL temporaires avec `POST /me/profile-images/presigned-urls`. Elle envoie ensuite chaque fichier avec `PUT` vers l’URL correspondante en indiquant le `Content-Type` fourni. Enfin, elle envoie les `type` et `key` reçus dans `PUT /me/profile-images`. Les formats acceptés sont JPEG, PNG et WebP, jusqu’à 10 Mo par photo. Les clés sont limitées au dossier de l’utilisateur connecté et l’API vérifie les objets dans R2 avant d’enregistrer leurs URL.

## Publications — `/api/products`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `GET /` | Non | `limit` (défaut 10, max 30), `offset` (défaut 0) | `200`, `products`, `total`, `has_more`, `next_offset` |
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
| `GET /conversation/:conversationId` | Aucun | `200`, tableau `messages` trié par date croissante |
| `POST /conversation/:conversationId` | `contenu`; `produit_id` facultatif | `201`, `message` |
| `POST /conversation/:conversationId/photos/presigned-url` | `contentType` | `200`, `key`, `uploadUrl`, `contentType` |
| `POST /conversation/:conversationId/photos` | `key` après transfert direct vers R2; `produit_id` facultatif | `201`, `message` avec `image_url` |
| `POST /conversation/:conversationId/delivered` | Aucun | `200`, nombre de messages acquittés |
| `POST /conversation/:conversationId/read` | Aucun | `200`, nombre de messages lus |

Seuls les participants peuvent accéder aux routes d’un fil. La liste conserve les champs historiques et renvoie aussi `profile_photo_url`, `dernier_sender_id`, `last_seen_at` et `is_online`. L’activité est mise à jour lors du chargement de la liste ou d’un fil; `is_online` signifie une activité dans les deux dernières minutes. Les messages renvoient `type`, `image_url`, `produit_id`, `delivered_at`, `read_at`, `status` et, si présent, un objet `produit` avec sa description et sa première image. Le `GET` historique garde son comportement historique et marque les messages entrants comme reçus et lus.

Chaque élément de `GET /api/messages/` fournit aussi `autre_user_id` et `is_seller`. L’application utilise ces champs pour ouvrir la vitrine publique du contact lorsqu’il est vendeur.

Pour une photo, l’API crée une URL R2 limitée à l’utilisateur et à la conversation. Le client fait un `PUT` direct vers `uploadUrl`, puis confirme la clé avec la route `/photos`; seuls JPEG, PNG et WebP jusqu’à 10 Mo sont acceptés.

La migration `20261130_message_attachments_receipts_presence.sql` ajoute les champs de pièces jointes, accusés et présence, sans supprimer ni renommer les colonnes existantes (`contenu`, `lu`).

## Routes de diagnostic

- `GET /` répond que le serveur est en ligne.
- En dehors de `NODE_ENV=production`, `GET /test-db` vérifie la connexion PostgreSQL et `GET /api/test-protected` vérifie l’authentification.
- Si `SERVE_LOCAL_UPLOADS=true`, les fichiers locaux sont accessibles sous `/uploads/*`.

### Annuaire des vendeurs

`GET /api/seller/directory` ne lit que les boutiques réellement présentes dans `seller_profiles`, jointes à leur compte utilisateur; aucun résultat de démonstration n’est ajouté. La recherche couvre le nom, la boutique, la catégorie, la localisation et les descriptions des produits. `localisation` accepte une recherche partielle dans le quartier et la localisation enregistrés; `quartier` reste accepté pour compatibilité. Le tri `tendance` privilégie le nombre réel de produits publiés dans les 30 derniers jours, puis les abonnés. La pagination renvoie 12 résultats par défaut (30 maximum), avec les compteurs, les URLs de logo et couverture, trois miniatures, l’état de suivi et le badge `nouveau` calculé sur les 30 derniers jours. `is_verified` est ajouté avec la valeur `FALSE` pour les boutiques existantes; seules les boutiques vérifiées par un processus de confiance peuvent ensuite être marquées.

`quartier` sur `seller_profiles` et `users` est facultatif. Le vendeur peut modifier sa catégorie et son quartier avec `PATCH /api/seller/me/directory-profile`; le membre peut enregistrer son propre quartier avec `PUT /api/auth/moi/quartier`. Le filtre de localisation utilise uniquement les informations enregistrées et ne demande pas la géolocalisation.

`GET /api/seller/following` calcule les nouveaux produits depuis la dernière consultation de chaque boutique, ou depuis la date de suivi si l’utilisateur ne l’a pas encore consultée. `POST /api/seller/following/:userId/seen` remet cet indicateur à jour. La migration `20261215_seller_discovery.sql` crée les marqueurs de consultation et les campagnes de découverte.

`GET /api/seller/discovery/campaigns` ne renvoie que les campagnes actives dont la période de diffusion est en cours. L’activation et la gestion de ces campagnes restent réservées au processus d’administration; aucune route d’administration n’est exposée par cette API.

### Exécution automatique des migrations

Au démarrage, `server.js` exécute `services/migrationRunner.js` avant d’ouvrir le port HTTP. Lors de la première initialisation, le lanceur vérifie les éléments essentiels du schéma historique, puis enregistre les migrations antérieures ou égales à `20261215_remove_user_profile_field.sql` comme baseline sans les réexécuter. Il applique ensuite, dans l’ordre, les migrations ajoutées après ce baseline. Chaque migration est exécutée avec une transaction, un verrou PostgreSQL évite les exécutions concurrentes pendant les déploiements, et une empreinte empêche de modifier une migration déjà appliquée. Si le baseline ne correspond pas à la base, ou si une migration échoue, le serveur ne démarre pas.

Les nouvelles migrations doivent utiliser un nom triable après le baseline, par exemple `20261216_description.sql`, et contenir `BEGIN;` au début et `COMMIT;` à la fin. Le rôle PostgreSQL de `DATABASE_URL` doit pouvoir créer et modifier les tables et index nécessaires.
