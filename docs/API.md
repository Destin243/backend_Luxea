# API LubConnect

## Connexion

L’URL de base de l’API en production est [`https://luxea-api-0pi2.onrender.com`](https://luxea-api-0pi2.onrender.com). Les routes métier sont préfixées par `/api` (par exemple `https://luxea-api-0pi2.onrender.com/api/auth/login`). En développement, le serveur utilise le port `3000` par défaut.

Les routes protégées demandent un jeton JWT dans l’en-tête :

```http
Authorization: Bearer <token>
```

Le jeton renvoyé par `/api/auth/login` expire après 7 jours. La plupart des routes acceptent du JSON (`Content-Type: application/json`). Les réponses d’erreur ont généralement la forme `{ "success": false, "message": "..." }`.

Une limite globale de 200 requêtes par adresse IP s’applique sur 15 minutes aux routes `/api`. La connexion est limitée à 10 requêtes par IP toutes les 15 minutes. La demande de code SMS est limitée à 4 requêtes par heure; les vérifications, réinitialisations et changements de mot de passe sont limités à 8 requêtes par 15 minutes.

## Authentification — `/api/auth`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `POST /register` | Non | `nom`, `prenom`, `date_naissance`, `mot_de_passe`; `telephone` et `email` sont facultatifs | `201`, `user` |
| `POST /login` | Non | `identifiant` (téléphone ou email), `mot_de_passe` | `200`, `token`, `user` |
| `GET /moi` | Oui | Aucun | `200`, `user` (avec `date_naissance`, `profile_photo_url` et `quartier`) |
| `PATCH /moi` | Oui | `nom`, `prenom`, `date_naissance`, `mot_de_passe_actuel` (obligatoire); l’e-mail et le téléphone passent par la vérification ci-dessous | `200`, utilisateur mis à jour |
| `POST /moi/contact-change/request` | Oui | `type` (`email` ou `phone`), `value` | `200`, code de vérification envoyé; SMTP/Twilio requis selon le contact |
| `POST /moi/contact-change/verify` | Oui | `type`, `code` à 6 chiffres | `200`, contact vérifié et enregistré |
| `PATCH /mot-de-passe` | Oui | `mot_de_passe_actuel`, `nouveau_mot_de_passe`, `confirmation_mot_de_passe` | `200`, mot de passe modifié; les autres sessions sont révoquées |
| `GET /securite/sessions` | Oui | Aucun | `200`, sessions actives du compte |
| `GET /securite/sessions/:sessionId` | Oui | Aucun | `200`, détails d’une session appartenant au compte |
| `DELETE /securite/sessions/:sessionId` | Oui | Aucun | `200`, session révoquée côté serveur |
| `DELETE /securite/sessions/autres` | Oui | Aucun | `200`, autres sessions révoquées |
| `POST /securite/deconnexion` | Oui | Aucun | `200`, session courante révoquée côté serveur |
| `GET /securite/historique` | Oui | `limit` optionnel (1–100) | `200`, événements de sécurité du compte |
| `POST /securite/historique/:eventId/signaler` | Oui | Aucun | `200`, signalement enregistré |
| `PUT /moi/quartier` | Oui | `quartier` (texte jusqu’à 160 caractères; vide pour effacer) | `200`, quartier enregistré |
| `POST /moi/photo/presigned-url` | Oui | `contentType` (`image/jpeg`, `image/png` ou `image/webp`) | `200`, `key` et URL temporaire R2 |
| `PUT /moi/photo` | Oui | `key` renvoyée par la route précédente | `200`, `profile_photo_url` enregistrée |
| `GET /moi/photo` | Oui | Aucun | `200`, `profile_photo_url` (ou `null`) |
| `POST /forgot-password` | Non | `identifiant` (téléphone ou email) | `202`; `503` si l’envoi SMS n’est pas configuré |
| `POST /verify-reset-code` | Non | `identifiant`, `code` à 6 chiffres | `200` si le code est valide |
| `POST /reset-password` | Non | `identifiant`, `code`, `nouveau_mot_de_passe` | `200` si le mot de passe est réinitialisé |

Les sessions utilisent un identifiant `sid` et un hachage SHA-256 du JWT en base; le middleware vérifie l’état de révocation côté serveur. Les anciens jetons valides sont adoptés au premier usage. Les événements sensibles sont consignés sans mot de passe ni jeton. Le mot de passe doit contenir entre 8 et 128 caractères, au moins une lettre et un chiffre, sans espace. Pour l’inscription, un numéro fourni doit être au format international, par exemple `+243...`.

### Photo de profil

1. Demander un lien d'envoi avec `POST /api/auth/moi/photo/presigned-url` et le type MIME.
2. Envoyer les octets de l'image en `PUT` vers `uploadUrl` avec le `Content-Type` indiqué.
3. Enregistrer la clé avec `PUT /api/auth/moi/photo`. L'API vérifie l'objet dans R2 avant de l'associer au compte. JPEG, PNG et WebP sont acceptés jusqu'à 10 Mo.
4. Récupérer l'URL avec `GET /api/auth/moi/photo` ou directement dans la réponse de `GET /api/auth/moi`. Pour l’inscription, un numéro fourni doit être au format international, par exemple `+243...`.

## Confidentialité — `/api/privacy`

Toutes les routes sont privées et limitées au compte authentifié. Les préférences sont enregistrées dans PostgreSQL et relues à chaque connexion.

| Méthode et route | Corps | Fonction |
|---|---|---|
| `GET /preferences` | Aucun | Lire ses préférences de confidentialité |
| `PATCH /preferences` | Champs explicitement autorisés | Modifier ses propres préférences |
| `GET /blocked-accounts?q=` | Recherche facultative | Lister ses comptes bloqués |
| `POST /blocked-accounts/:userId` | Aucun | Bloquer un compte existant |
| `DELETE /blocked-accounts/:userId` | Aucun | Débloquer un compte de sa propre liste |
| `GET /message-settings` | Aucun | Lire qui peut ouvrir une nouvelle conversation (`everyone`, `followers`, `nobody`) |
| `PATCH /message-settings` | `who_can_message` | Modifier cette règle; elle est contrôlée lors de l’ouverture d’une nouvelle conversation |
| `POST /data-export` | `mot_de_passe` | Télécharger l’export JSON des données associées au compte |
| `POST /reports` | `target_type`, `target_id`, `reason`, `details` facultatif | Signaler un compte, une boutique, un produit ou un commentaire |
| `GET /reports/pending` | Modérateur | Aucun | Lister les signalements en attente |
| `PATCH /reports/:id` | Modérateur | `status`: `reviewed`, `dismissed` ou `actioned` | Enregistrer la décision de modération |

Les blocages sont vérifiés sur les conversations, messages, commentaires, soutiens et suivis de boutiques. La présence, la dernière connexion, les accusés de lecture, l’affichage du nom et de la photo personnels et les commentaires sont appliqués côté serveur. Les informations privées d’authentification ne sont pas renvoyées par les API publiques.

Les réglages vendeur `commercial_requests_enabled`, `availability_status` et `interaction_visibility` sont exposés dans le profil vendeur et appliqués aux nouvelles conversations, messages, commentaires et soutiens. Le contact téléphonique public exige le consentement vendeur et l’activation de `show_phone` dans les préférences de confidentialité du compte.

## Boutique — `/api/seller`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `POST /` | Oui | `nom_boutique`, `categorie`, `ville`, `commune`, `quartier`, `description` (≤ 500), `telephone_public`, `identity_certified`, `seller_terms_version`, `logo_key`, `cover_key` | `201`, boutique créée avec médias dans une transaction |
| `POST /onboarding/images/presigned-urls` | Oui, avant la création | `images`: logo et cover JPEG | `200`, URLs R2 temporaires et clés propres à l’utilisateur |
| `GET /terms` | Non | Aucun | `200`, version et texte publiés; `available=false` tant que la configuration légale manque |
| `GET /me` | Oui | Aucun | `200`, `estVendeur`, `boutique` (ou `null`), compteurs, statut et motif de modération |
| `PATCH /me/profile` | Oui, propriétaire | Champs parmi `nom_boutique`, `categorie`, `localisation`, `telephone`, `description`, `telephone_public` | `200`, boutique mise à jour |
| `PATCH /me/privacy-settings` | Oui, propriétaire | `commercial_requests_enabled`, `availability_status` (`available`/`unavailable`), `interaction_visibility` (`everyone`/`followers`/`nobody`) | `200`, réglages professionnels |
| `POST /me/moderation/resubmit` | Oui, propriétaire | Aucun | `200`, boutique rejetée remise en attente après correction des images |
| `GET /moderation/pending` | Oui, compte de modération configuré | Aucun | `200`, boutiques en attente avec logo et couverture |
| `PATCH /moderation/:sellerId` | Oui, compte de modération configuré | `status=approved` ou `status=rejected` et `note` obligatoire au rejet | `200`, décision enregistrée et auditée |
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

`GET /me` renvoie aussi `profile_photo_url`, `cover_photo_url`, `ville`, `commune`, `telephone_public` et le statut de modération. Les migrations créent `seller_profile_media` pour enregistrer ces URL par boutique. La migration d’onboarding ajoute `ville`, `commune`, le consentement téléphonique horodaté, la version des conditions acceptées, la certification de l’activité, le statut distinct de modération et les clés de téléversement temporaires. Les anciennes boutiques restent présentes; leurs nouveaux champs géographiques sont nuls et leur téléphone n’est pas exposé par la route publique sans consentement explicite. `GET /:userId/photos` renvoie les images de toutes les publications, triées des plus récentes aux plus anciennes, puis par position dans chaque publication.

Pour créer une boutique, l’application demande d’abord les URL temporaires d’onboarding, envoie le logo et la couverture directement dans R2, puis fournit les deux clés à `POST /`. Cette dernière route vérifie l’appartenance des clés, le type réel, le poids maximal de 10 Mo et les dimensions minimales (logo carré 512 px, couverture 1280 × 720 au format 16:9), puis crée le profil et ses médias dans une transaction. Les transferts temporaires expirent après 24 heures et sont supprimés par le nettoyage périodique. La création reste désactivée par l’API tant que `SELLER_TERMS_VERSION` et `SELLER_TERMS_TEXT` ne contiennent pas de vraies conditions vendeurs publiées. Les nouveaux profils commencent avec `moderation_status=pending` et `is_verified` inchangé; les routes de modération utilisent une allowlist explicite de comptes administrateurs configurée côté serveur.

Pour envoyer les photos d’une boutique existante, l’application demande les URL temporaires avec `POST /me/profile-images/presigned-urls`. Elle envoie ensuite chaque fichier avec `PUT` vers l’URL correspondante en indiquant le `Content-Type` fourni. Enfin, elle envoie les `type` et `key` reçus dans `PUT /me/profile-images`. Les formats acceptés sont JPEG, PNG et WebP, jusqu’à 10 Mo par photo. Les clés sont limitées au dossier de l’utilisateur connecté et l’API vérifie les objets dans R2 avant d’enregistrer leurs URL.

## Publications — `/api/products`

| Méthode et route | Auth | Corps de la requête | Réponse nominale |
|---|---|---|---|
| `GET /` | Non | `limit` (défaut 10, max 30), `offset` (défaut 0) | `200`, `products`, `total`, `has_more`, `next_offset` |
| `POST /presigned-urls` | Oui, vendeur | `images`: tableau d’objets `{ "contentType": "image/jpeg" }` | `200`, tableau `urls` avec `key`, `uploadUrl`, `contentType` |
| `POST /finaliser` | Oui, vendeur | `description`, `imageKeys` (clés renvoyées par la route précédente) | `201`, `product`, `images` |
| `POST /:id/soutien` | Oui | Aucun | `200`, `soutiens`, `aSoutenu`; cette action ajoute ou retire le soutien |
| `GET /:id/commentaires` | Non | `limit` (défaut 30, max 100), `offset` (défaut 0) | `200`, `commentaires`, `total`, `has_more`, `next_offset` |
| `POST /:id/commentaires` | Oui | `commentaire`, `parent_comment_id` facultatif | `201`, `comment`, nombre `commentaires`; le parent crée une réponse |
| `PATCH /:id/commentaires/:commentId` | Oui, auteur | `commentaire` | `200`, commentaire modifié |
| `DELETE /:id/commentaires/:commentId` | Oui, auteur | Aucun | `200`, commentaire supprimé et compteur actualisé; ses réponses sont supprimées avec lui |

Les commentaires peuvent être signalés avec `POST /api/privacy/reports` (`target_type: "comment"`, `target_id`, `reason`). Les raisons acceptées sont `spam`, `fraud`, `harassment`, `inappropriate` et `other`.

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
| `DELETE /conversation/:conversationId/messages/:messageId` | Aucun | `200`, masque le message dans la boîte de réception de l'utilisateur courant |
| `POST /conversation/:conversationId/messages/:messageId/reactions` | `reaction` | `200`, ajoute/remplace la réaction de l'utilisateur courant |
| `DELETE /conversation/:conversationId/messages/:messageId/reactions` | Aucun | `200`, retire la réaction de l'utilisateur courant |

Seuls les participants peuvent accéder aux routes d’un fil. La liste conserve les champs historiques et renvoie aussi `profile_photo_url`, `dernier_sender_id`, `last_seen_at` et `is_online`. L’activité est mise à jour lors du chargement de la liste ou d’un fil; `is_online` signifie une activité dans les deux dernières minutes. Les messages renvoient `type`, `image_url`, `produit_id`, `delivered_at`, `read_at`, `status` et, si présent, un objet `produit` avec sa description et sa première image. Le `GET` historique garde son comportement historique et marque les messages entrants comme reçus et lus.

Chaque élément de `GET /api/messages/` fournit aussi `autre_user_id` et `is_seller`. L’application utilise ces champs pour ouvrir la vitrine publique du contact lorsqu’il est vendeur.

Pour une photo, l’API crée une URL R2 limitée à l’utilisateur et à la conversation. Le client fait un `PUT` direct vers `uploadUrl`, puis confirme la clé avec la route `/photos`; seuls JPEG, PNG et WebP jusqu’à 10 Mo sont acceptés.

La migration `20261130_message_attachments_receipts_presence.sql` ajoute les champs de pièces jointes, accusés et présence, sans supprimer ni renommer les colonnes existantes (`contenu`, `lu`).

Les messages texte acceptent aussi `reply_to_message_id`. Le serveur vérifie que le message cité appartient à la même conversation et qu'il est visible pour l'utilisateur. `GET /conversation/:conversationId` renvoie `reply_to` et l'agrégat des réactions. `GET` marque les messages lus par défaut; `?mark_read=false` ne fait qu'accuser leur réception. Cette option permet au client de laisser les messages non lus pendant que l'utilisateur consulte l'historique.

Une connexion WebSocket authentifiée est disponible sur `/api/messages/ws?conversationId=<id>` avec `Authorization: Bearer <JWT>`. Le serveur valide le JWT, la session active, la participation au fil et les blocages avant l'upgrade. Les événements client acceptés sont `{"type":"typing","active":true|false}`; le serveur limite leur fréquence et ne les transmet qu'aux autres participants. Les événements serveur `typing`, `message` et `message_update` ne sont envoyés qu'aux clients autorisés du fil. Le client se reconnecte avec délai progressif et recharge l'historique HTTP après reconnexion.

Le relais WebSocket conserve les connexions en mémoire dans chaque processus Node.js. Pour diffuser instantanément entre plusieurs instances, il faudra le relier à un pub/sub partagé; le rechargement HTTP du client reste le mécanisme de resynchronisation.

La migration `20261224_message_interactions_realtime.sql` ajoute les références de réponse, les masquages par utilisateur et les réactions. Le masquage est uniquement « pour moi »; il ne supprime pas le message chez les autres participants.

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


### Modération des boutiques

Les nouveaux vendeurs commencent avec `moderation_status=pending` et restent masqués de l’annuaire, de la fiche, des avis, des photos, des publications, des campagnes de découverte et des nouveaux suivis publics. Pour leur permettre d’être examinés, le backend expose `GET /api/seller/moderation/pending` et `PATCH /api/seller/moderation/:sellerId`. Ces routes exigent un jeton valide et l’identifiant numérique du compte doit figurer dans `SELLER_MODERATOR_USER_IDS` (liste séparée par des virgules). Le PATCH accepte `{"status":"approved"}` ou `{"status":"rejected","note":"…"}`; une raison est obligatoire pour un rejet. Le système enregistre le compte modérateur, la date et la note. Le vendeur consulte le motif sur `/api/seller/me`; après correction du profil et des médias, `POST /api/seller/me/moderation/resubmit` remet sa boutique en attente. L’approbation rend la boutique publique sans modifier `is_verified`; seule une certification séparée peut attribuer ce badge.

## Notifications

Les routes ci-dessous nécessitent un jeton Bearer valide. Les préférences et la boîte sont liées exclusivement au compte du jeton.

- `GET /api/notifications/preferences` : préférences de notification (création des valeurs par défaut au premier accès).
- `PATCH /api/notifications/preferences` : modifie une ou plusieurs clés booléennes autorisées : `new_messages`, `comments`, `supports`, `seller_customer_messages`, `seller_product_interactions`, `seller_new_followers`, `marketing_consent`. Les clés professionnelles requièrent une boutique; le consentement marketing est désactivé par défaut.
- `GET /api/notifications/inbox?limit=50&offset=0` : liste les notifications internes du compte courant (limite maximale 100), avec leurs métadonnées.
- `GET /api/notifications/inbox/unread-count` : renvoie le nombre de notifications non lues.
- `POST /api/notifications/inbox/:id/read` : marque comme lue une notification appartenant au compte courant.
- `POST /api/notifications/inbox/read-all` : marque toutes les notifications du compte courant comme lues.
- `DELETE /api/notifications/inbox/:id` : supprime une notification appartenant au compte courant.

Les préférences d’alertes de sécurité se lisent et se modifient avec `GET` et `PATCH /api/auth/securite/alertes`. Les clés acceptées sont `new_login`, `password_changed` et `new_device`. Les événements activés créent une notification dans la boîte intégrée à l’application et envoient aussi un e-mail si SMTP est configuré. La vérification d’une nouvelle adresse e-mail requiert SMTP (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`); la vérification d’un numéro utilise Twilio.

La double authentification TOTP utilise `GET /api/auth/securite/2fa`, `POST /api/auth/securite/2fa/setup` (`mot_de_passe`), `POST /api/auth/securite/2fa/enable` (`code`) et `POST /api/auth/securite/2fa/disable` (`mot_de_passe`, `code`). L’activation renvoie les codes de récupération une seule fois; la connexion exige ensuite `code_2fa` ou un code de récupération.

La migration `20261219_notification_preferences.sql` ajoute les préférences et la boîte interne. Les événements actuellement branchés sont les nouveaux messages, commentaires, soutiens et abonnements boutique. Les textes de notification ne contiennent pas le contenu du message. Aucun service push, e-mail, SMS, campagne marketing ou file durable d’envoi n’est configuré.


## Préférence de langue

- `PATCH /api/auth/moi/langue` (Bearer) reçoit `{ "language": "fr" | "en" | "system" }`. La validation renvoie le code stable `UNSUPPORTED_LANGUAGE` lorsque le code n’est pas pris en charge.
- `GET /api/auth/moi` inclut `preferred_language`; l’inscription et la connexion renvoient aussi cette préférence.
- La migration `20261219_user_language.sql` ajoute la valeur par défaut `fr`.
