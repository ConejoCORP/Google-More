/*
 * Google More — « Corriger les titres copiés » : lecture du presse-papier (tools/youtube-titles/titles.js)
 * et parcours complet dans le vrai service worker, avec Gemini et le presse-papier simulés.
 *
 *   node test/test-titres-copies.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const RACINE = path.join(__dirname, '..');
let echecs = 0;
const verifie = (nom, ok, detail) => {
  if (!ok) echecs++;
  console.log((ok ? '  OK   ' : '  ECHEC') + ' ' + nom + (ok || detail === undefined ? '' : '   -> ' + JSON.stringify(detail)));
};

// Réponse de Gemini : corrections = { numéro: titre corrigé } ; sautes = numéros qu'il oublie.
const reponse = (titres, corrections = {}, sautes = []) => JSON.stringify({
  titres: titres.map((t, i) => ({ n: i + 1, ok: !(i + 1 in corrections), corrige: corrections[i + 1] || t, explication: '' }))
    .filter((e) => !sautes.includes(e.n))
});

function serviceWorker(gemini, { copieOk = true } = {}) {
  const session = {};
  const copies = [];
  const ecouteurs = [];
  const prompts = [];
  let popups = 0;
  const noop = () => {};
  const ecoute = { addListener: noop, removeListener: noop };
  const ctx = {
    console, setTimeout, clearTimeout, TextEncoder, TextDecoder, URL, Promise,
    fetch: async () => ({ ok: false, status: 404 }),
    chrome: {
      runtime: {
        getManifest: () => ({ version: '0' }), getURL: (p) => p, onConnect: ecoute, onStartup: ecoute, onInstalled: ecoute,
        onMessage: { addListener: (f) => ecouteurs.push(f) }
      },
      management: { getSelf: async () => ({ installType: 'development' }) },
      storage: {
        local: { get: async () => ({}), set: async () => {} },
        session: { get: async () => ({}), set: async (o) => { Object.assign(session, o); } },
        sync: { get: async (d) => d },                       // réglages par défaut : remplacement automatique activé
        onChanged: ecoute
      },
      tabs: { create: noop, query: async () => [] },
      action: { setBadgeText: noop, setBadgeBackgroundColor: noop },
      downloads: { onChanged: ecoute },
      scripting: { executeScript: async () => { throw new Error('aucune page ne doit être modifiée'); }, insertCSS: async () => {} }
    }
  };
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...f) => f.forEach((x) => vm.runInContext(fs.readFileSync(path.join(RACINE, x), 'utf8'), ctx, { filename: x }));
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(RACINE, 'background.js'), 'utf8'), ctx, { filename: 'background.js' });
  // Ce qui touche au navigateur est remplacé ; tout le reste est le vrai code.
  ctx.gmOpenGemini = async () => ({ tabId: 1, windowId: 2, previousWindowId: 3 });
  ctx.gmWaitTabLoaded = async () => {};
  ctx.gmCloseGemini = async () => {};
  ctx.gmOpenPopup = async () => { popups++; };
  ctx.gmTalkToGemini = async (_job, prompt) => { prompts.push(prompt); return gemini(prompt); };
  ctx.gmCopyText = async (t) => { if (copieOk) copies.push(t); return copieOk; };
  ctx.flashBadge = noop;

  const envoyer = (msg) => new Promise((ok) => { for (const f of ecouteurs) f(msg, {}, ok); });
  const corriger = async (text) => {
    const res = await envoyer({ type: 'gemini-titles-copied', text });
    for (let i = 0; res.ok && i < 200 && !(session.gmJob && session.gmJob.finishedAt); i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 5));
    return { res, job: session.gmJob };
  };
  return { corriger, copies, prompts, popups: () => popups, T: ctx.GM_TITLES };
}

const A = "J'ai tout acheté sur les Jeux les plus Pay2Win de Roblox...";
const B = "J'ai Joué au Jeux les plus PAY TO WIN de Roblox..";
const B_OK = "J'ai Joué aux Jeux les plus PAY TO WIN de Roblox..";
const C = 'J’ai Joué aux Jeux les Plus CHER de Roblox…';
const C_OK = 'J’ai Joué aux Jeux les Plus CHERS de Roblox…';

(async () => {
  console.log('1. Trois titres copiés, deux fautifs');
  {
    // Gemini corrige, mais touche aussi aux majuscules et aux points : le garde-fou doit les ignorer.
    const sw = serviceWorker(() => reponse([A, B, C], {
      2: "J'ai joué aux jeux les plus pay to win de Roblox...", 3: 'J’ai joué aux jeux les plus chers de Roblox…'
    }));
    const { job } = await sw.corriger([A, B, C].join('\n'));
    verifie('presse-papier : liste corrigée, une ligne par titre, même ordre', sw.copies[0] === [A, B_OK, C_OK].join('\n'), sw.copies);
    verifie('majuscules et ponctuation intactes', !/joué|\.\.\.$/m.test(sw.copies[0].split('\n')[1]), sw.copies[0]);
    verifie('un seul prompt, avec les trois titres', sw.prompts.length === 1 && [A, B, C].every((t) => sw.prompts[0].includes(t)));
    verifie('une seule copie, puis le popup se rouvre avec le rapport', sw.copies.length === 1 && sw.popups() === 1 && job.copied === true);
    verifie('aucune page modifiée, même avec le remplacement automatique activé', job.status === 'done' && !job.applied, job.error);
  }

  console.log('\n2. Aucune faute');
  {
    const sw = serviceWorker(() => reponse([A, B_OK]));
    const { job } = await sw.corriger(`${A}\n${B_OK}`);
    verifie('presse-papier inchangé', sw.copies.length === 0 && job.status === 'done', sw.copies);
  }

  console.log('\n3. Disposition gardée : lignes vides, puces, numéros, doublons, fins de ligne Windows');
  {
    const sw = serviceWorker(() => reponse([B, A, B, C], { 1: B_OK, 3: B_OK, 4: C_OK }));
    await sw.corriger(`1. ${B}\r\n\r\n- ${A}\r\n2) ${B}\r\n${C}\r\n`);
    verifie('tout est rendu à sa place', sw.copies[0] === `1. ${B_OK}\n\n- ${A}\n2) ${B_OK}\n${C_OK}\n`, sw.copies[0]);
    verifie('puces et numéros non envoyés à Gemini', sw.prompts[0].includes(`1. ${B}\n2. ${A}\n3. ${B}\n4. ${C}`), sw.prompts[0].slice(-260));
    const nombre = sw.T.parseCopied('100 jours dans Minecraft\n24h sur un jeu interdit');
    verifie('« 100 jours », « 24h » : ce sont bien des titres, pas des numéros', nombre.titles[0] === '100 jours dans Minecraft' && nombre.titles[1] === '24h sur un jeu interdit', nombre.titles);
  }

  console.log('\n4. Gemini oublie un titre');
  {
    const sw = serviceWorker(() => reponse([A, B, C], { 3: C_OK }, [2]));
    const { job } = await sw.corriger([A, B, C].join('\n'));
    verifie('le titre oublié reste tel quel, sans recevoir celui du suivant', sw.copies[0] === [A, B, C_OK].join('\n'), sw.copies[0]);
    verifie('et il est signalé comme non vérifié', job.report.items[1].ok === null);
  }

  console.log('\n5. Réponse illisible');
  {
    const sw = serviceWorker(() => 'Désolé, je ne peux pas répondre.');
    const { job } = await sw.corriger(`${A}\n${B}`);
    verifie('presse-papier inchangé, réponse montrée telle quelle', sw.copies.length === 0 && job.report.parsed === false && /Désolé/.test(job.result));
  }

  console.log('\n6. Copie refusée par le navigateur');
  {
    const sw = serviceWorker(() => reponse([B], { 1: B_OK }), { copieOk: false });
    const { job } = await sw.corriger(B);
    verifie('le popup garde la liste corrigée pour la copier lui-même', job.copied === false && job.output === B_OK, job.output);
  }

  console.log('\n7. Ce qui n’est pas une liste de titres est refusé avant d’ouvrir Gemini');
  {
    const sw = serviceWorker(() => { throw new Error('Gemini ne doit pas être appelé'); });
    const vide = await sw.corriger('  \n\n ');
    verifie('presse-papier vide', !vide.res.ok && /un par ligne/.test(vide.res.error), vide.res);
    const trop = await sw.corriger(Array.from({ length: 101 }, (_, i) => `Titre ${i}`).join('\n'));
    verifie('plus de 100 lignes : refusé, jamais tronqué en silence', !trop.res.ok && /101 lignes/.test(trop.res.error), trop.res);
    const article = await sw.corriger(`${A}\n\n${'mot '.repeat(100)}`);
    verifie('une ligne trop longue, avec son vrai numéro', !article.res.ok && /ligne 3 /.test(article.res.error), article.res);
    verifie('Gemini jamais ouvert, presse-papier intact', sw.prompts.length === 0 && sw.copies.length === 0);
  }

  console.log('\n' + (echecs ? echecs + ' ECHEC(S)' : 'tout passe'));
  process.exit(echecs ? 1 : 0);
})();
