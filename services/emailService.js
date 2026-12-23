const nodemailer = require('nodemailer');

const configure = () => {
  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASSWORD;
  if (!host || !user || !pass || !process.env.SMTP_FROM) return null;
  return nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user, pass },
  });
};

const envoyerCodeVerificationEmail = async ({ email, code }) => {
  const transport = configure();
  if (!transport) throw new Error('La configuration SMTP est incomplète.');
  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: 'Code de vérification Luxea',
    text: `Ton code de vérification Luxea est ${code}. Il expire dans 10 minutes.`,
  });
};

const envoyerAlerteSecuriteEmail = async ({ email, eventType }) => {
  const transport = configure();
  if (!transport || !email) return false;
  const descriptions = {
    login_success: 'Une nouvelle connexion à ton compte vient d’être effectuée.',
    new_device: 'Une connexion depuis un nouvel appareil a été détectée.',
    password_changed: 'Le mot de passe de ton compte vient d’être modifié.',
    password_reset: 'Le mot de passe de ton compte vient d’être réinitialisé.',
  };
  await transport.sendMail({
    from: process.env.SMTP_FROM,
    to: email,
    subject: 'Alerte de sécurité Luxea',
    text: `${descriptions[eventType] || 'Une activité de sécurité a été détectée.'} Si tu n’es pas à l’origine de cette action, sécurise ton compte.`,
  });
  return true;
};

module.exports = { envoyerCodeVerificationEmail, envoyerAlerteSecuriteEmail };
