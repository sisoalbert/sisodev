/**
 * Legal copy for the public pages (`/privacypolicy`, `/terms`, `/cookiepolicy`) and the in-app
 * `profile/terms` screen. One source of truth so the website and the app never disagree.
 *
 * Draft copy written to match how the app actually behaves (see `docs/`). Have it reviewed by
 * someone qualified before a public launch, and bump `LEGAL_LAST_UPDATED` on every change.
 */

export const LEGAL_LAST_UPDATED = '29 December 2026';
export const LEGAL_CONTACT_EMAIL = 'support@sisodev.com';
export const APP_NAME = 'Siso';
export const APP_WEBSITE = 'https://www.sisodev.com';

/** A paragraph, or a bulleted list. */
export type LegalBlock = string | { list: readonly string[] };

export type LegalSection = {
  heading: string;
  blocks: readonly LegalBlock[];
};

export type LegalDocKey = 'privacy' | 'terms' | 'cookies' | 'licensing';

export type LegalDoc = {
  title: string;
  /** Short label for tabs and cross-links. */
  shortTitle: string;
  summary: string;
  intro: string;
  sections: readonly LegalSection[];
};

/** Public URL of each document; `licensing` only lives inside the app. */
export const LEGAL_ROUTES = {
  privacy: '/privacypolicy',
  terms: '/terms',
  cookies: '/cookiepolicy',
} as const satisfies Partial<Record<LegalDocKey, string>>;

const privacy: LegalDoc = {
  title: 'Privacy Policy',
  shortTitle: 'Privacy',
  summary: 'What we collect, why we collect it and how you stay in control.',
  intro: `${APP_NAME} is a personal assistant for developers: notes, chats, automations and account tools in one app on iOS, Android and the web. This policy explains what personal data ${APP_NAME} ("we", "us") handles when you use the app or ${APP_WEBSITE}, and the choices you have. We collect only what we need to run the service, and we never sell your data.`,
  sections: [
    {
      heading: '1. Ways to sign in',
      blocks: [
        'You can create an account and sign in in three ways. Each one shares a different set of data with us:',
        {
          list: [
            'Email and password: you give us your email address and a password. We store the password only as a salted PBKDF2-SHA-256 hash, never in plain text, and nobody at Siso can read it. We send a one-time code to confirm your email address and to reset a forgotten password.',
            'Sign in with Google: Google shares your Google account ID, email address, whether that email is verified, your name and your profile picture URL. We never receive your Google password.',
            'Sign in with Apple: Apple shares a unique Apple user ID and, the first time you sign in, the name and email address you choose to share. If you pick "Hide My Email", we only see an Apple private relay address, and messages we send to it are forwarded by Apple. We never receive your Apple ID password.',
          ],
        },
      ],
    },
    {
      heading: '2. Data we collect',
      blocks: [
        {
          list: [
            'Account data: email address, username (assigned from your email at sign-up, and changeable), optional profile photo, whether your email is verified, the sign-in methods linked to your account and when you created your account.',
            'Content you create: notes, chat messages with other users, voice messages you record, read receipts and any automations you set up.',
            'AI agents: the agents you create (name, username, description, instructions and look), your chats with them, the memory each agent keeps about you (short facts it saves, or that you type in), the notes an agent writes for you and the reminders it sets for you in its chat.',
            'AI activity records: for each agent reply or reminder it posts, a record of what the agent did, including the AI model calls and actions it took (such as creating a reminder, saving a memory or updating one of its notes) with their inputs, results and timings, kept with that chat. For the notes an agent writes, these records include the title but not the text; and a daily count per agent of replies and actions.',
            'AI usage records: for each request an agent makes to an AI model, which agent, account and chat it was for, the model, the time, whether it worked, and how many tokens it used and what it cost. They do not contain your messages or the agent\'s replies.',
            'Time zone: your device\'s time zone, so agents set reminders at your local time.',
            'Session and security data: for every device you are signed in on, a hashed session token, when the session was created, last used and expires, the IP address, the device user agent and, in the mobile apps, the device model. You can see these devices and sign them out under Connections. We also keep short-lived counters keyed by IP address or account to block brute-force and abuse.',
            'Sign-up and account activity: the approximate place (country and city) and network you signed up from, and whether you used the web, iOS or Android app. We also keep a security log of account events (sign-ups, sign-ins, failed sign-ins, sign-outs (including signing out another device), password resets, account deletion, and each time a Siso administrator opens one of your AI agents or its chat) with the same coarse location, network and app type. This location comes from your IP address; the log does not store the IP address itself or the email typed into a failed sign-in.',
            'Verification codes: one-time email codes, stored only as hashes and deleted once used or expired.',
          ],
        },
        'We do not collect your contacts, precise location, advertising identifiers or browsing history, and the app contains no third-party analytics or advertising SDKs.',
      ],
    },
    {
      heading: '3. How we use your data',
      blocks: [
        {
          list: [
            'To create your account, sign you in and keep you signed in.',
            'To store and sync your notes, chats and settings across your devices.',
            'To let other users find you by username or exact email address so they can start a chat with you.',
            'To send service emails: email verification, password reset and important account notices. We do not send marketing email.',
            'To run the AI features you choose to use: replies from your AI agents (with their reminders, memory and notes), note summaries and turning handwriting into text. See "AI features" below.',
            'To operate, troubleshoot and improve AI agents, and to investigate abuse, using the AI activity records described above, and to track what they cost to run, using the AI usage records.',
            'To protect the service: rate limiting, detecting abuse and investigating security incidents.',
            'To meet legal obligations.',
          ],
        },
        'Where the GDPR or a similar law applies, we rely on the contract with you (to provide the service), our legitimate interests (to keep it secure) and legal obligations. Where we rely on consent, you can withdraw it at any time.',
      ],
    },
    {
      heading: '4. Google user data',
      blocks: [
        `This section explains how ${APP_NAME} handles data it receives from Google when you choose "Sign in with Google".`,
        {
          list: [
            'Data we access: we request only the basic openid, email and profile scopes. From these Google gives us your Google account ID, your email address and whether it is verified, your name and your profile picture URL. We do not request access to Gmail, Google Drive, Contacts, Calendar or any other Google service, and we never receive your Google password.',
            'How we use it: to create your Siso account, to sign you in and to show your name and photo in the app. We do not use Google user data for advertising, profiling or training AI models, and we do not sell it.',
            'How we store it: your Google account ID, email, name and photo are stored with your account in our database on Cloudflare, protected by encryption in transit (HTTPS) and access controls. We use the sign-in token from Google only to confirm who you are, and we do not keep Google access or refresh tokens.',
            'Who we share it with: no one, except the infrastructure providers listed in section 6 that host the service for us, where you ask us to, where it is needed for security, or where the law requires it. Other Siso users only see your username and profile photo.',
            'How long we keep it and how to delete it: we keep it while your account exists. Deleting your account from Profile › Settings removes it, and you can also email us to ask for deletion. You can revoke Siso\'s access at any time at myaccount.google.com/permissions.',
          ],
        },
        `${APP_NAME}'s use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.`,
      ],
    },
    {
      heading: '5. AI features',
      blocks: [
        `${APP_NAME}'s AI features only run when you use them. To produce an answer, we send the content they need to OpenRouter, a service that passes the request to an AI model run by a third-party model provider:`,
        {
          list: [
            'AI agents: when you message one of your agents, we send its name, description and instructions, the memory it keeps about you, its upcoming reminders, the titles of the notes it has written (and the text of any it opens to answer you), your local date, time and time zone, and the last 20 messages of that chat. If you send your agent a voice message, we also send the recording, to turn it into text the agent can read. We do not send your email address, your other chats or the notes you write yourself.',
            'Note summaries: the title and text of the note you ask to summarise.',
            'Handwriting to text: an image of the handwriting you select.',
          ],
        },
        'Your AI agents use the AI model you choose for each agent, or our default model if you do not choose one; the app shows each model and the company that makes it. For note summaries and handwriting we use free AI models, and OpenRouter picks the model for each request. Model providers handle what they receive under their own policies. Some providers, especially of free models, log the prompts and answers they receive and may use them to improve or train their models, under OpenRouter\'s and the provider\'s own policies. Do not put passwords, financial details or other sensitive information into your AI agents, or into notes or handwriting you send to an AI feature.',
        'There is a monthly limit on how much your AI agents can be used, based on what the AI models cost to run. We keep a monthly total for your account, and email you when you reach the limit.',
        'AI answers can be wrong or incomplete. Check anything important before you rely on it.',
      ],
    },
    {
      heading: '6. Who can see your data',
      blocks: [
        'Other Siso users can see your username and profile photo, and the messages you send them. Profile photos are served from a public address so they load fast, so treat your photo as public. Notes are private to your account. Your AI agents, your chats with them and the notes they write are private to you: other users cannot see them. An agent can only open the notes it wrote itself, not yours or another agent\'s.',
        `Siso administrators can see account details (such as your email, username, sign-up origin, sessions and how much content you have) to run and protect the service. For AI agents only, they can also see an agent's settings, its memory and reminders, and your chat with it, including the AI activity records, to operate, troubleshoot and improve the feature and to investigate abuse. They can also see the AI usage records. Every time an administrator opens one of your agents or its chat, it is recorded in your account's security log. The admin tools do not show your notes, the text of notes your agents write (unless it is quoted in the agent's chat) or your chats with other people.`,
        'We share data only with the providers that run the service for us. Except for AI model providers (see "AI features" above), their terms limit their use of it to providing their service to us:',
        {
          list: [
            'Cloudflare: hosts our API, database (D1), realtime chat (Durable Objects) and storage for profile photos, note photos and voice messages (R2).',
            'Vercel: hosts the web app at sisodev.com and our admin dashboard.',
            'Resend: delivers verification and password reset emails.',
            'OpenRouter and the AI model providers it routes to: run the AI features, as described in "AI features" above.',
            'Expo (EAS): delivers app updates. Update checks send basic device and app version details, not your account data.',
            'Google and Apple: only when you choose to sign in with them, under their own privacy policies.',
          ],
        },
        'We may disclose data if the law requires it, to protect the rights and safety of users, or as part of a merger or acquisition, in which case this policy continues to apply.',
      ],
    },
    {
      heading: '7. Where your data is stored',
      blocks: [
        'Our providers run infrastructure around the world, so your data may be processed outside your country. Where required we rely on safeguards such as the EU Standard Contractual Clauses. All traffic between the app and our servers is encrypted with HTTPS.',
      ],
    },
    {
      heading: '8. How long we keep it',
      blocks: [
        {
          list: [
            'Account data and content: until you delete it or delete your account.',
            'Sessions: up to 30 days of inactivity, or until you sign out.',
            'Verification codes: until used, or a short time after they expire.',
            'Rate-limit counters: minutes to hours.',
            'Account security log: 90 days.',
            'AI agents, their chats, memory, notes and reminders: until you delete them, the agent or your account.',
            'Voice messages: until you delete the message, its chat or your account.',
            'AI activity records: the most recent 300 per agent chat, until the chat is deleted; daily counts per agent: 90 days.',
            'Your monthly AI usage totals: until you delete your account.',
            'AI usage records: 365 days. If you delete the agent or your account sooner, we remove the link to your account and chat and keep only the usage numbers with the agent\'s internal ID.',
          ],
        },
        'Deleting an AI agent deletes its chat, memory, notes, reminders and activity records, but not its AI usage records, which are kept without the link to you as described above. When you delete your account we delete your profile, notes, sessions, verification codes, profile photo, security log and AI agents, and every 1:1 conversation you are part of, for both participants. We keep one record that the account was deleted, with its date and approximate location, for up to 90 days. Residual copies can persist in provider backups for a limited time before they are overwritten.',
      ],
    },
    {
      heading: '9. Security',
      blocks: [
        'Passwords are hashed with PBKDF2 and a unique salt. Session tokens are random 256-bit values that we store only as SHA-256 hashes. On phones the token lives in the platform secure store (Keychain or Keystore). On the web, sessions use secure, HttpOnly cookies or browser storage. No system is perfectly secure, so tell us right away if you think your account has been compromised.',
      ],
    },
    {
      heading: '10. Your rights and choices',
      blocks: [
        'Depending on where you live (for example under the GDPR, UK GDPR or CCPA), you may have the right to access, correct, delete or export your data, and to object to or restrict some processing. In the app you can:',
        {
          list: [
            'Change your username and profile photo.',
            'See, edit or clear what each AI agent remembers about you (New chat › Manage › Memory), read or delete the notes your agents write in the Notes tab, delete reminders from the Automations tab, or delete an agent with its chat.',
            'Sign out of one device or every device.',
            'Delete your account from Profile › Settings.',
            'Disconnect Siso from Google at myaccount.google.com/permissions, or from Apple in your Apple ID settings under "Sign in with Apple".',
          ],
        },
        `For anything else, email ${LEGAL_CONTACT_EMAIL}. We answer within 30 days. You can also complain to your local data protection authority.`,
      ],
    },
    {
      heading: '11. Children',
      blocks: [
        `${APP_NAME} is not meant for children under 13, or under 16 where local law sets a higher age. We do not knowingly collect their data. If you think a child has given us data, contact us and we will delete it.`,
      ],
    },
    {
      heading: '12. Changes and contact',
      blocks: [
        `We will post any changes here and update the date at the top. If a change is significant, we will tell you in the app or by email before it takes effect. Questions about privacy: ${LEGAL_CONTACT_EMAIL}.`,
      ],
    },
  ],
};

const terms: LegalDoc = {
  title: 'Terms & Conditions',
  shortTitle: 'Terms',
  summary: 'The rules for using Siso.',
  intro: `These terms are an agreement between you and ${APP_NAME} for the use of the ${APP_NAME} apps and ${APP_WEBSITE} (the "service"). By creating an account or using the service you agree to them and to our Privacy Policy. If you do not agree, do not use the service.`,
  sections: [
    {
      heading: '1. Eligibility',
      blocks: [
        'You must be at least 13 years old, or the minimum age of digital consent where you live, to use Siso. If you use Siso on behalf of an organisation, you confirm that you can accept these terms for it.',
      ],
    },
    {
      heading: '2. Your account',
      blocks: [
        'You can sign up with email and password, with Google or with Apple. Give accurate information, and keep your password and devices secure. When you sign in with Google or Apple, their terms also apply to that sign-in, and you are responsible for keeping access to that account.',
        'You are responsible for everything that happens under your account. Tell us at once if you think someone else has accessed it. Usernames must not impersonate others or be offensive, and we may reclaim a username that breaks this rule.',
      ],
    },
    {
      heading: '3. Your content',
      blocks: [
        'You own the notes, messages, code snippets and other content you put into Siso. You give us a limited, worldwide licence to host, store, copy, process and display that content only to run the service for you and the people you chat with. The licence ends when you delete the content or your account, except for short-lived backups.',
        'You confirm that you have the rights to the content you share and that it does not break the law or anyone else\'s rights.',
      ],
    },
    {
      heading: '4. Acceptable use',
      blocks: [
        'When using Siso, do not:',
        {
          list: [
            'Break the law, or harass, threaten, spam or defraud other users.',
            'Upload malware or content that infringes intellectual property or privacy rights.',
            'Probe, scan, overload or try to bypass the security or rate limits of the service, except in a coordinated disclosure agreed with us in writing.',
            'Access other people\'s accounts or data, or scrape the service.',
            'Reverse engineer the service except where the law allows it, or resell it without permission.',
          ],
        },
      ],
    },
    {
      heading: '5. Developer content',
      blocks: [
        'Siso helps you organise developer work, but code, commands or suggestions stored or shown in the app are provided as is. Review anything before you run it in production. We are not responsible for losses caused by running code or automations you set up.',
      ],
    },
    {
      heading: '6. The service',
      blocks: [
        'Siso is currently free. We are always improving it, so features may change, be added or be removed. We may deliver updates over the air. If we ever introduce paid plans, we will show the price and terms before you pay, and nothing will be charged without your agreement.',
      ],
    },
    {
      heading: '7. Third-party services',
      blocks: [
        'Siso relies on third parties such as Google, Apple, Cloudflare, Vercel, Resend, Expo, and OpenRouter and the AI model providers it routes to. Their services are governed by their own terms, and we are not responsible for them. AI agent replies and other AI output are generated automatically and can be wrong; check anything important before relying on it.',
      ],
    },
    {
      heading: '8. Ending your account',
      blocks: [
        'You can stop using Siso and delete your account at any time from Profile › Settings. We may suspend or close accounts that break these terms or put other users or the service at risk. Where it is reasonable, we will warn you first and explain why.',
      ],
    },
    {
      heading: '9. Disclaimers',
      blocks: [
        'The service is provided "as is" and "as available". As far as the law allows, we make no warranties, express or implied, including fitness for a particular purpose, and we do not promise that the service will be uninterrupted, secure or error free, or that data will never be lost. Keep your own copies of anything important.',
      ],
    },
    {
      heading: '10. Limitation of liability',
      blocks: [
        'As far as the law allows, Siso is not liable for indirect, incidental, special, consequential or punitive damages, or for lost profits, data or goodwill. Our total liability for any claim about the service is limited to the greater of the amount you paid us in the 12 months before the claim or 50 US dollars. Nothing in these terms limits liability that cannot be limited by law, or your statutory rights as a consumer.',
      ],
    },
    {
      heading: '11. Apple App Store',
      blocks: [
        'If you downloaded Siso from the App Store, these terms are between you and Siso, not Apple. Apple has no obligation to provide maintenance or support and is not responsible for claims about the app, but Apple and its subsidiaries are third-party beneficiaries of these terms and may enforce them. Apple\'s Licensed Application End User License Agreement applies where these terms do not cover something.',
      ],
    },
    {
      heading: '12. Changes and contact',
      blocks: [
        `We may update these terms. If a change is significant, we will tell you in the app or by email before it takes effect. Continuing to use Siso after that means you accept the new terms. Questions: ${LEGAL_CONTACT_EMAIL}.`,
      ],
    },
  ],
};

const cookies: LegalDoc = {
  title: 'Cookie Policy',
  shortTitle: 'Cookies',
  summary: 'The cookies and browser storage the Siso web app uses.',
  intro: `This policy explains how ${APP_WEBSITE} and the ${APP_NAME} web app use cookies and similar browser storage. The short version: we only use what is strictly necessary to sign you in, keep you secure and remember your settings. We use no advertising, tracking or analytics cookies, so there is no cookie banner to dismiss.`,
  sections: [
    {
      heading: '1. What cookies and local storage are',
      blocks: [
        'Cookies are small text files a website stores in your browser. Local storage is a similar browser feature that keeps data on your device. The mobile apps do not use cookies. They keep your session in the phone\'s secure storage instead.',
      ],
    },
    {
      heading: '2. What we use',
      blocks: [
        {
          list: [
            'siso_session (cookie, strictly necessary): keeps you signed in when the web app uses cookie sign-in. It is HttpOnly, Secure and SameSite=Lax, so page scripts cannot read it, and it expires after 30 days of inactivity or when you sign out.',
            'Session token (local storage, strictly necessary): keeps you signed in to the web app between visits. It is removed when you sign out or your session expires.',
            'Theme preference (local storage, functional): remembers whether you chose light, dark or system appearance.',
          ],
        },
      ],
    },
    {
      heading: '3. Sign in with Google and Apple',
      blocks: [
        'When you choose Sign in with Google or Sign in with Apple, you are briefly sent to accounts.google.com or appleid.apple.com. Those sites set their own cookies to sign you in and protect against fraud. Those cookies are controlled by Google and Apple under their own cookie policies, not by us.',
      ],
    },
    {
      heading: '4. Infrastructure',
      blocks: [
        'Our hosting and security providers, Cloudflare and Vercel, may set or read strictly necessary cookies to route traffic and block bots and attacks. They are not used to track you across websites.',
      ],
    },
    {
      heading: '5. Your choices',
      blocks: [
        'Because we only use strictly necessary and functional storage, the law does not require consent for them. You can still block or delete cookies and site data in your browser settings at any time, but if you block them you will not be able to stay signed in to the web app.',
        'If we ever add analytics or other non-essential cookies, we will update this policy and ask for your consent first where the law requires it.',
      ],
    },
    {
      heading: '6. Contact',
      blocks: [`Questions about cookies: ${LEGAL_CONTACT_EMAIL}.`],
    },
  ],
};

const licensing: LegalDoc = {
  title: 'Licensing',
  shortTitle: 'Licensing',
  summary: 'How the app and the software inside it may be used.',
  intro: 'How the app and the software inside it may be used.',
  sections: [
    {
      heading: 'The app',
      blocks: [
        `${APP_NAME} is licensed to you for personal use on devices you own or control. You may not copy, resell or reverse engineer it except where the law allows.`,
      ],
    },
    {
      heading: 'Open source software',
      blocks: [
        'The app is built with open source software including Expo, React Native, React, Zustand, Hono and Cloudflare Workers. Each is used under its own licence, and their copyright notices remain with their authors.',
      ],
    },
    {
      heading: 'Trademarks',
      blocks: [
        'Google, Sign in with Google, Apple, Sign in with Apple and other third-party names and logos mentioned in the app belong to their respective owners.',
      ],
    },
  ],
};

export const LEGAL_DOCS: Record<LegalDocKey, LegalDoc> = { privacy, terms, cookies, licensing };
