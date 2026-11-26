# SMS de récupération du mot de passe

Le backend envoie les codes avec l'API SMS de Twilio. Les identifiants restent
dans l'environnement du serveur et ne doivent jamais être ajoutés à Git ni
partagés dans le code mobile.

Configurer ces variables dans l'environnement de déploiement :

```text
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_MESSAGING_SERVICE_SID=...
```

`TWILIO_MESSAGING_SERVICE_SID` peut être remplacé par `TWILIO_FROM` si le
compte dispose d'un expéditeur compatible. Le Messaging Service est préférable
pour gérer plusieurs destinations internationales. Twilio doit aussi autoriser
les pays de destination et disposer d'un expéditeur approuvé pour chacun.

Les numéros à l'inscription doivent être enregistrés au format international
E.164, par exemple `+243...`. Une adresse e-mail peut être utilisée pour
retrouver le compte, mais le SMS part vers le numéro associé à ce compte.

Avant de déployer la nouvelle version, appliquer une fois la migration :

```sh
psql "$DATABASE_URL" -f migrations/20261123_password_reset_codes.sql
```

La migration invalide les anciens codes stockés en clair, renomme la colonne
`code` en `code_hash` et ajoute le compteur des essais. Sans les identifiants
Twilio, le backend démarre normalement, mais la route de récupération répond
que le SMS n'est pas activé et n'envoie aucun message.
