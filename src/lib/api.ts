// Accès à l'API : jeton dans l'en-tête, année scolaire choisie ajoutée aux requêtes, erreurs en français.

// Fixée à la construction (next.config.ts : NEXT_PUBLIC_API_URL, ou VITE_API_URL de l'ancien site).
export const API_URL = process.env.CETIC_API_URL ?? 'http://localhost:4000/api';

const CLE_JETON = 'cetic-jeton';
const CLE_ANNEE = 'cetic-annee';
// Profil de l'utilisateur connecté, gardé avec la session : le site s'ouvre tout de suite, sans attendre le serveur.
const CLE_PROFIL = 'cetic-profil';

// Une lecture sans réponse après ce délai est abandonnée (puis réessayée par l'appelant) au lieu d'attendre indéfiniment.
const DELAI_LECTURE = 15_000;

function lireStockage(cle: string): string | null {
  try {
    return localStorage.getItem(cle);
  } catch {
    return null;
  }
}

function ecrireStockage(cle: string, valeur: string | null) {
  try {
    if (valeur === null) localStorage.removeItem(cle);
    else localStorage.setItem(cle, valeur);
  } catch {
    // stockage indisponible (navigation privée) : la session ne survivra pas au rechargement
  }
}

// Jeton gardé dans localStorage (« rester connecté ») ou sessionStorage (effacé à la fermeture du navigateur).
function lireSession(cle: string): string | null {
  try {
    return sessionStorage.getItem(cle);
  } catch {
    return null;
  }
}

let jeton = lireStockage(CLE_JETON) ?? lireSession(CLE_JETON);
let anneeId = lireStockage(CLE_ANNEE);

export const session = {
  jeton: () => jeton,
  definirJeton(j: string | null, persistant = true) {
    jeton = j;
    ecrireStockage(CLE_JETON, persistant ? j : null);
    try {
      if (j && !persistant) sessionStorage.setItem(CLE_JETON, j);
      else sessionStorage.removeItem(CLE_JETON);
    } catch {
      // stockage de session indisponible
    }
    // Fin de session : le profil gardé part avec le jeton.
    if (!j) session.definirProfil(null);
  },
  /** Profil gardé avec la session (JSON), ou null. */
  profil<T>(): T | null {
    const brut = lireStockage(CLE_PROFIL) ?? lireSession(CLE_PROFIL);
    if (!brut || !jeton) return null;
    try {
      return JSON.parse(brut) as T;
    } catch {
      return null;
    }
  },
  /** Garde le profil au même endroit que le jeton (localStorage si « rester connecté », sinon sessionStorage). */
  definirProfil(p: unknown) {
    const persistant = lireStockage(CLE_JETON) !== null;
    const brut = p === null || p === undefined ? null : JSON.stringify(p);
    ecrireStockage(CLE_PROFIL, persistant ? brut : null);
    try {
      if (brut && !persistant) sessionStorage.setItem(CLE_PROFIL, brut);
      else sessionStorage.removeItem(CLE_PROFIL);
    } catch {
      // stockage de session indisponible
    }
  },
  // Jeton neuf de la même session : gardé au même endroit que l'ancien.
  renouvelerJeton(j: string) {
    session.definirJeton(j, lireStockage(CLE_JETON) !== null);
  },
  annee: () => anneeId,
  definirAnnee(id: string | null) {
    anneeId = id;
    ecrireStockage(CLE_ANNEE, id);
  },
};

/** L'utilisateur a renoncé à enregistrer après un avertissement (doublon probable) : rien à afficher. */
export class Abandon extends Error {
  constructor() {
    super('Enregistrement abandonné.');
  }
}

export class ErreurApi extends Error {
  // details : le corps JSON de la réponse (par exemple les erreurs ligne par ligne d'une saisie groupée).
  constructor(public statut: number, message: string, public details?: unknown) {
    super(message);
  }
}

let surExpiration: (() => void) | null = null;
export function quandSessionExpire(f: () => void) {
  surExpiration = f;
}

function url(chemin: string, avecAnnee = true): string {
  const u = new URL(API_URL + chemin);
  if (avecAnnee && anneeId && !u.searchParams.has('anneeId')) u.searchParams.set('anneeId', anneeId);
  return u.toString();
}

async function traiter(r: Response) {
  if (r.status === 401 && jeton) {
    session.definirJeton(null);
    surExpiration?.();
  }
  // Session prolongée (RG-04) : l'API renvoie un jeton neuf dès que l'ancien a plus d'une heure.
  const neuf = r.headers.get('X-Jeton');
  if (neuf && jeton && r.status !== 401) session.renouvelerJeton(neuf);
  if (!r.ok) {
    let message = `Erreur ${r.status}`;
    let details: unknown;
    try {
      details = await r.json();
      const j = details as { message?: string } | null;
      if (j?.message) message = j.message;
    } catch {
      // réponse sans JSON
    }
    throw new ErreurApi(r.status, message, details);
  }
}

export async function api<T = unknown>(
  chemin: string,
  options: { methode?: string; corps?: unknown; annee?: boolean; entetes?: Record<string, string> } = {},
): Promise<T> {
  let r: Response;
  // Seules les lectures ont un délai : une écriture coupée côté navigateur pourrait être enregistrée quand même par
  // le serveur, puis renvoyée en double par l'utilisateur.
  const methode = options.methode ?? 'GET';
  const arret = methode === 'GET' ? new AbortController() : null;
  const minuterie = arret ? setTimeout(() => arret.abort(), DELAI_LECTURE) : null;
  try {
    r = await fetch(url(chemin, options.annee !== false), {
      method: methode,
      signal: arret?.signal,
      headers: {
        ...(options.corps !== undefined && !(options.corps instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
        ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}),
        ...options.entetes,
      },
      body:
        options.corps === undefined
          ? undefined
          : options.corps instanceof FormData
            ? options.corps
            : JSON.stringify(options.corps),
    });
  } catch {
    throw new ErreurApi(
      0,
      arret?.signal.aborted
        ? 'Le serveur met trop de temps à répondre. Réessayez dans un instant.'
        : 'Impossible de joindre le serveur. Vérifiez votre connexion.',
    );
  } finally {
    if (minuterie) clearTimeout(minuterie);
  }
  await traiter(r);
  if (r.status === 204) return undefined as T;
  return r.json() as Promise<T>;
}

// Téléchargement d'un fichier (PDF, Excel) : ouvre le PDF dans un onglet, enregistre le reste.
export async function telecharger(chemin: string, options: { methode?: string; corps?: unknown; ouvrir?: boolean } = {}) {
  const onglet = options.ouvrir ? window.open('', '_blank') : null;
  try {
    const r = await fetch(url(chemin), {
      method: options.methode ?? 'GET',
      headers: {
        ...(options.corps ? { 'Content-Type': 'application/json' } : {}),
        ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}),
      },
      body: options.corps ? JSON.stringify(options.corps) : undefined,
    });
    await traiter(r);
    const blob = await r.blob();
    const nom = r.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'document';
    const lien = URL.createObjectURL(blob);
    if (onglet) {
      onglet.location.href = lien;
    } else {
      const a = document.createElement('a');
      a.href = lien;
      a.download = nom;
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(lien), 60_000);
  } catch (e) {
    onglet?.close();
    throw e;
  }
}

// Adresse d'une image protégée (le jeton passe en paramètre car <img> n'envoie pas d'en-tête).
export function urlProtegee(chemin: string, version?: string | null): string {
  const u = new URL(API_URL + chemin);
  if (jeton) u.searchParams.set('jeton', jeton);
  if (version) u.searchParams.set('v', version);
  return u.toString();
}
