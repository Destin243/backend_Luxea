const normaliserTelephoneE164 = (telephone) => {
  if (typeof telephone !== 'string') {
    return null;
  }

  const compact = telephone.trim().replace(/[\s().-]/g, '');
  const normalisePrefixeInternational = compact.startsWith('00')
    ? `+${compact.slice(2)}`
    : compact;

  return /^\+[1-9]\d{7,14}$/.test(normalisePrefixeInternational)
    ? normalisePrefixeInternational
    : null;
};

const twilioEstConfigure = () => Boolean(
  process.env.TWILIO_ACCOUNT_SID &&
  process.env.TWILIO_AUTH_TOKEN &&
  (
    process.env.TWILIO_MESSAGING_SERVICE_SID ||
    process.env.TWILIO_FROM
  )
);

const envoyerSmsCodeReinitialisation = async ({ telephone, code, purpose = 'reset' }) => {
  const to = normaliserTelephoneE164(telephone);

  if (!to) {
    throw new Error('Le numéro doit être au format international E.164.');
  }

  if (!twilioEstConfigure()) {
    throw new Error('La configuration SMS Twilio est incomplète.');
  }

  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`;
  const body = new URLSearchParams({
    To: to,
    Body: purpose === 'verification'
      ? `Ton code de vérification Luxea est ${code}. Il expire dans 10 minutes. Ne le partage avec personne.`
      : `Ton code de réinitialisation Lubconnect est ${code}. Il expire dans 10 minutes. Ne le partage avec personne.`,
  });

  if (process.env.TWILIO_MESSAGING_SERVICE_SID) {
    body.set('MessagingServiceSid', process.env.TWILIO_MESSAGING_SERVICE_SID);
  } else {
    body.set('From', process.env.TWILIO_FROM);
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    // Ne pas journaliser la réponse du fournisseur : elle peut contenir
    // le numéro de destination et des métadonnées du message.
    throw new Error(`Le fournisseur SMS a répondu avec le statut ${response.status}.`);
  }
};

module.exports = {
  envoyerSmsCodeReinitialisation,
  normaliserTelephoneE164,
  twilioEstConfigure,
};
