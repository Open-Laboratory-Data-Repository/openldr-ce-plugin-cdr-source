import { getOpenldr } from './sdk';

// The page carries its own strings in en, fr and pt. It runs in a sandboxed iframe and cannot
// read studio's. Bundles are flat, with the same keys in each language (i18n.test.ts checks).
export type Locale = 'en' | 'fr' | 'pt';
type Bundle = Record<string, string>;

const en: Bundle = {
  "title": "CDR source",
  "loading": "Loading…",
  "loadError": "The page could not load: {error}",
  "source.heading": "Choose the database connector",
  "source.help": "These are the SQL Server connectors an admin allowed for this plugin.",
  "source.none": "No connector is allowed for this plugin yet. Open Settings, then Connectors. In the row menu of the SQL Server connector for the source database, choose Plugin access and allow this plugin.",
  "source.check": "Check connection",
  "source.checking": "Checking the connection…",
  "source.checkPassed": "The connection works.",
  "source.checkFailed": "The connection check failed at: {step}. Open Settings, Connectors and run Diagnose on this connector for advice.",
  "source.checkError": "The connection check could not run: {error}",
  "diag.config": "Settings",
  "diag.dns": "Server name",
  "diag.browser": "SQL Server Browser",
  "diag.tcp": "Port",
  "diag.login": "Login",
  "diag.version": "Server version",
  "status.pass": "Passed",
  "status.warn": "Warning",
  "status.fail": "Failed",
  "status.skip": "Skipped",
  "options.dataDb": "Data database",
  "options.dataDbHelp": "The name of the source database that holds the data. Leave empty to use the plugin's default name.",
  "options.globalDb": "Global database",
  "options.globalDbHelp": "The name of the source database that holds the shared settings. Leave empty to use the plugin's default name.",
  "options.dictDb": "Dictionary database",
  "options.dictDbHelp": "The name of the source database that holds the dictionary. Leave empty to use the plugin's default name.",
  "problem.dbName": "A database name may hold letters, digits and _ only, up to 64 characters.",
  "run.actionError": "That did not work: {error}",
  "run.pollError": "Progress could not be read. Trying again.",
  "copy.help": "Copies the rows of the source database to this server's own disk. The server does the copying and carries on after a lost link or a restart, so you can leave this page. There is one copy for each connector. Nothing is imported into OpenLDR yet.",
  "copy.optionsHeading": "Database names",
  "copy.locked": "These are the options the copy was started with. Stop the copy to change them.",
  "copy.lockedStopping": "These are the options the copy was started with. You can change them once it has stopped.",
  "copy.lockedDeleting": "This copy is being deleted. These are the options it had. You can start a new copy once the delete is done.",
  "copy.start": "Start copy",
  "copy.continue": "Continue copy",
  "copy.starting": "Starting…",
  "copy.startError": "The copy could not start: {error}",
  "copy.status.queued": "Queued. The server starts it within a few seconds.",
  "copy.status.running": "Copying",
  "copy.status.waiting": "Waiting for the source. It will try again by itself.",
  "copy.status.stopping": "Stopping after this page",
  "copy.status.stopped": "Stopped",
  "copy.status.completed": "Finished",
  "copy.status.completedSkipped": "Finished, with keys left out",
  "copy.status.failed": "Failed",
  "copy.status.deleting": "Deleting the copied rows",
  "copy.summary": "{n} of an unknown number of requests.",
  "copy.summaryDone": "Requests copied: {n}.",
  "copy.summaryKeys": "Keys read: {n}.",
  "copy.updated": "Last update: {time}.",
  "copy.col.set": "Set",
  "copy.col.keys": "Keys read",
  "copy.col.rows": "Rows",
  "copy.col.bytes": "Size",
  "copy.col.state": "State",
  "copy.set.copying": "Copying",
  "copy.set.waiting": "Waiting",
  "copy.set.done": "Done",
  "copy.set.reread": "To be read again",
  "copy.set.partial": "Partly copied",
  "copy.set.notStarted": "Not started",
  "copy.set.deleting": "Deleting",
  "copy.waiting": "Tries so far: {n}. Waiting since {since}.",
  "copy.lastError": "Last error: {error}",
  "copy.skipped": "Keys left out: {n}. This copy is not complete. They will be tried again at the end of each pass and each time the copy is started.",
  "copy.menu": "Copy actions",
  "copy.actions": "Page actions",
  "copy.stop": "Stop",
  "copy.delete": "Delete copy",
  "copy.deleteTitle": "Delete this copy?",
  "copy.deleteBody": "This deletes the copy of {connector} from this server. Rows: {rows}. Size: {size}. Reading these rows again over the link can take days.",
  "copy.deleteType": "Type {id} to confirm.",
  "copy.deleteConfirm": "Delete copy",
  "copy.cancel": "Cancel",
  "copy.deleted": "The copy was deleted.",
  "copy.rereadTitle": "Read again from the start?",
  "copy.rereadBody": "These will be read again from the start: {sets}",
  "copy.rereadHelp": "An option changed what these sets read. The rows copied so far for them are deleted first. Other sets keep their rows.",
  "copy.rereadYes": "Read again",
  "size.B": "B",
  "size.KiB": "KiB",
  "size.MiB": "MiB",
  "size.GiB": "GiB",
  "size.TiB": "TiB",
};

const fr: Bundle = {
  "title": "CDR source",
  "loading": "Chargement…",
  "loadError": "La page n’a pas pu se charger : {error}",
  "source.heading": "Choisir le connecteur de base de données",
  "source.help": "Ce sont les connecteurs SQL Server qu’un administrateur a autorisés pour ce plugin.",
  "source.none": "Aucun connecteur n’est encore autorisé pour ce plugin. Ouvrez Paramètres, puis Connecteurs. Dans le menu de la ligne du connecteur SQL Server de la base source, choisissez Accès des plugins et autorisez ce plugin.",
  "source.check": "Vérifier la connexion",
  "source.checking": "Vérification de la connexion…",
  "source.checkPassed": "La connexion fonctionne.",
  "source.checkFailed": "La vérification a échoué à l’étape : {step}. Ouvrez Paramètres, Connecteurs et lancez Diagnostiquer sur ce connecteur pour obtenir des conseils.",
  "source.checkError": "La vérification n’a pas pu s’exécuter : {error}",
  "diag.config": "Paramètres",
  "diag.dns": "Nom du serveur",
  "diag.browser": "SQL Server Browser",
  "diag.tcp": "Port",
  "diag.login": "Connexion",
  "diag.version": "Version du serveur",
  "status.pass": "Réussi",
  "status.warn": "Avertissement",
  "status.fail": "Échec",
  "status.skip": "Ignoré",
  "options.dataDb": "Base de données",
  "options.dataDbHelp": "Le nom de la base source qui contient les données. Laissez vide pour utiliser le nom par défaut du plugin.",
  "options.globalDb": "Base globale",
  "options.globalDbHelp": "Le nom de la base source qui contient les paramètres partagés. Laissez vide pour utiliser le nom par défaut du plugin.",
  "options.dictDb": "Base du dictionnaire",
  "options.dictDbHelp": "Le nom de la base source qui contient le dictionnaire. Laissez vide pour utiliser le nom par défaut du plugin.",
  "problem.dbName": "Un nom de base ne peut contenir que des lettres, des chiffres et _, 64 caractères au plus.",
  "run.actionError": "Cela n’a pas fonctionné : {error}",
  "run.pollError": "La progression n’a pas pu être lue. Nouvel essai.",
  "copy.help": "Copie les lignes de la base source sur le disque de ce serveur. Le serveur fait la copie et continue après une coupure de la connexion ou un redémarrage. Vous pouvez donc quitter cette page. Il y a une copie par connecteur. Rien n’est encore importé dans OpenLDR.",
  "copy.optionsHeading": "Noms des bases",
  "copy.locked": "Ce sont les options avec lesquelles la copie a été lancée. Arrêtez la copie pour les changer.",
  "copy.lockedStopping": "Ce sont les options avec lesquelles la copie a été lancée. Vous pourrez les changer une fois la copie arrêtée.",
  "copy.lockedDeleting": "Cette copie est en cours de suppression. Ce sont les options qu’elle avait. Vous pourrez lancer une nouvelle copie une fois la suppression terminée.",
  "copy.start": "Lancer la copie",
  "copy.continue": "Reprendre la copie",
  "copy.starting": "Lancement…",
  "copy.startError": "La copie n’a pas pu démarrer : {error}",
  "copy.status.queued": "En file d’attente. Le serveur la lance dans quelques secondes.",
  "copy.status.running": "Copie en cours",
  "copy.status.waiting": "En attente de la source. OpenLDR réessaiera de lui-même.",
  "copy.status.stopping": "Arrêt après cette page",
  "copy.status.stopped": "Arrêtée",
  "copy.status.completed": "Terminée",
  "copy.status.completedSkipped": "Terminée, avec des clés laissées de côté",
  "copy.status.failed": "Échec",
  "copy.status.deleting": "Suppression des lignes copiées",
  "copy.summary": "Demandes lues : {n}, sur un total encore inconnu.",
  "copy.summaryDone": "Demandes copiées : {n}.",
  "copy.summaryKeys": "Clés lues : {n}.",
  "copy.updated": "Dernière mise à jour : {time}.",
  "copy.col.set": "Ensemble",
  "copy.col.keys": "Clés lues",
  "copy.col.rows": "Lignes",
  "copy.col.bytes": "Taille",
  "copy.col.state": "État",
  "copy.set.copying": "Copie en cours",
  "copy.set.waiting": "En attente",
  "copy.set.done": "Terminé",
  "copy.set.reread": "À relire",
  "copy.set.partial": "Copié en partie",
  "copy.set.notStarted": "Pas commencé",
  "copy.set.deleting": "Suppression",
  "copy.waiting": "Essais jusqu’ici : {n}. En attente depuis {since}.",
  "copy.lastError": "Dernière erreur : {error}",
  "copy.skipped": "Clés laissées de côté : {n}. Cette copie n’est pas complète. Elles seront réessayées à la fin de chaque passage et à chaque lancement de la copie.",
  "copy.menu": "Actions de la copie",
  "copy.actions": "Actions de la page",
  "copy.stop": "Arrêter",
  "copy.delete": "Supprimer la copie",
  "copy.deleteTitle": "Supprimer cette copie ?",
  "copy.deleteBody": "Cela supprime de ce serveur la copie de {connector}. Lignes : {rows}. Taille : {size}. Relire ces lignes par la connexion peut prendre des jours.",
  "copy.deleteType": "Saisissez {id} pour confirmer.",
  "copy.deleteConfirm": "Supprimer la copie",
  "copy.cancel": "Annuler",
  "copy.deleted": "La copie a été supprimée.",
  "copy.rereadTitle": "Relire depuis le début ?",
  "copy.rereadBody": "Ces ensembles seront relus depuis le début : {sets}",
  "copy.rereadHelp": "Une option modifiée change ce que lisent ces ensembles. Les lignes déjà copiées pour eux sont d’abord supprimées. Les autres ensembles gardent leurs lignes.",
  "copy.rereadYes": "Relire",
  "size.B": "o",
  "size.KiB": "Kio",
  "size.MiB": "Mio",
  "size.GiB": "Gio",
  "size.TiB": "Tio",
};

const pt: Bundle = {
  "title": "CDR source",
  "loading": "A carregar…",
  "loadError": "Não foi possível carregar a página: {error}",
  "source.heading": "Escolher o conector da base de dados",
  "source.help": "Estes são os conectores SQL Server que um administrador autorizou para este plugin.",
  "source.none": "Ainda nenhum conector está autorizado para este plugin. Abra Definições e depois Conectores. No menu da linha do conector SQL Server da base de dados de origem, escolha Acesso de plugins e autorize este plugin.",
  "source.check": "Verificar a ligação",
  "source.checking": "A verificar a ligação…",
  "source.checkPassed": "A ligação funciona.",
  "source.checkFailed": "A verificação falhou no passo: {step}. Abra Definições, Conectores e execute Diagnosticar neste conector para obter ajuda.",
  "source.checkError": "Não foi possível executar a verificação: {error}",
  "diag.config": "Definições",
  "diag.dns": "Nome do servidor",
  "diag.browser": "SQL Server Browser",
  "diag.tcp": "Porta",
  "diag.login": "Início de sessão",
  "diag.version": "Versão do servidor",
  "status.pass": "Passou",
  "status.warn": "Aviso",
  "status.fail": "Falhou",
  "status.skip": "Ignorado",
  "options.dataDb": "Base dos dados",
  "options.dataDbHelp": "O nome da base de dados de origem que contém os dados. Deixe vazio para usar o nome predefinido do plugin.",
  "options.globalDb": "Base de dados global",
  "options.globalDbHelp": "O nome da base de dados de origem que contém as definições partilhadas. Deixe vazio para usar o nome predefinido do plugin.",
  "options.dictDb": "Base de dados do dicionário",
  "options.dictDbHelp": "O nome da base de dados de origem que contém o dicionário. Deixe vazio para usar o nome predefinido do plugin.",
  "problem.dbName": "Um nome de base de dados só pode ter letras, dígitos e _, no máximo 64 caracteres.",
  "run.actionError": "Isso não funcionou: {error}",
  "run.pollError": "Não foi possível ler o progresso. A tentar de novo.",
  "copy.help": "Copia as linhas da base de dados de origem para o disco deste servidor. O servidor faz a cópia e continua depois de uma ligação perdida ou de um reinício, por isso pode sair desta página. Há uma cópia por conector. Ainda não é importado nada para o OpenLDR.",
  "copy.optionsHeading": "Nomes das bases de dados",
  "copy.locked": "Estas são as opções com que a cópia foi iniciada. Pare a cópia para as mudar.",
  "copy.lockedStopping": "Estas são as opções com que a cópia foi iniciada. Pode mudá-las quando a cópia tiver parado.",
  "copy.lockedDeleting": "Esta cópia está a ser eliminada. Estas são as opções que tinha. Pode iniciar uma nova cópia quando a eliminação terminar.",
  "copy.start": "Iniciar cópia",
  "copy.continue": "Continuar cópia",
  "copy.starting": "A iniciar…",
  "copy.startError": "Não foi possível iniciar a cópia: {error}",
  "copy.status.queued": "Na fila. O servidor inicia-a dentro de alguns segundos.",
  "copy.status.running": "A copiar",
  "copy.status.waiting": "À espera da origem. Voltará a tentar automaticamente.",
  "copy.status.stopping": "A parar depois desta página",
  "copy.status.stopped": "Parada",
  "copy.status.completed": "Concluída",
  "copy.status.completedSkipped": "Concluída, com chaves deixadas de fora",
  "copy.status.failed": "Falhou",
  "copy.status.deleting": "A eliminar as linhas copiadas",
  "copy.summary": "Pedidos lidos: {n}, de um total ainda desconhecido.",
  "copy.summaryDone": "Pedidos copiados: {n}.",
  "copy.summaryKeys": "Chaves lidas: {n}.",
  "copy.updated": "Última atualização: {time}.",
  "copy.col.set": "Conjunto",
  "copy.col.keys": "Chaves lidas",
  "copy.col.rows": "Linhas",
  "copy.col.bytes": "Tamanho",
  "copy.col.state": "Estado",
  "copy.set.copying": "A copiar",
  "copy.set.waiting": "À espera",
  "copy.set.done": "Concluído",
  "copy.set.reread": "Por ler de novo",
  "copy.set.partial": "Copiado em parte",
  "copy.set.notStarted": "Não iniciado",
  "copy.set.deleting": "A eliminar",
  "copy.waiting": "Tentativas até agora: {n}. À espera desde {since}.",
  "copy.lastError": "Último erro: {error}",
  "copy.skipped": "Chaves deixadas de fora: {n}. Esta cópia não está completa. Serão tentadas de novo no fim de cada passagem e sempre que a cópia for iniciada.",
  "copy.menu": "Ações da cópia",
  "copy.actions": "Ações da página",
  "copy.stop": "Parar",
  "copy.delete": "Eliminar cópia",
  "copy.deleteTitle": "Eliminar esta cópia?",
  "copy.deleteBody": "Isto elimina deste servidor a cópia de {connector}. Linhas: {rows}. Tamanho: {size}. Ler estas linhas de novo pela ligação pode levar dias.",
  "copy.deleteType": "Escreva {id} para confirmar.",
  "copy.deleteConfirm": "Eliminar cópia",
  "copy.cancel": "Cancelar",
  "copy.deleted": "A cópia foi eliminada.",
  "copy.rereadTitle": "Ler de novo desde o início?",
  "copy.rereadBody": "Estes conjuntos serão lidos de novo desde o início: {sets}",
  "copy.rereadHelp": "Uma opção mudou o que estes conjuntos leem. As linhas já copiadas para eles são eliminadas primeiro. Os outros conjuntos mantêm as suas linhas.",
  "copy.rereadYes": "Ler de novo",
  "size.B": "B",
  "size.KiB": "KiB",
  "size.MiB": "MiB",
  "size.GiB": "GiB",
  "size.TiB": "TiB",
};

export const bundles: Record<Locale, Bundle> = { en, fr, pt };

// The iframe's language is fixed for the session, so it is read once.
let resolved: Locale | null = null;

export function resolveLocale(): Locale {
  if (resolved) return resolved;
  let loc = '';
  try {
    loc = (getOpenldr().locale ?? '').slice(0, 2).toLowerCase();
  } catch {
    loc = '';
  }
  resolved = loc === 'fr' || loc === 'pt' ? loc : 'en';
  return resolved;
}

/** Test-only: forget the language so a test can set its own. */
export function resetLocale(): void {
  resolved = null;
}

/** The string for `key` in the page language, falling back to English, then to the key. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const value = bundles[resolveLocale()][key] ?? en[key] ?? key;
  if (!vars) return value;
  return value.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Whether a string exists for `key`. Lets a caller fall back to a raw code. */
export function has(key: string): boolean {
  return key in en;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat(resolveLocale()).format(n);
}

const SIZE_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;

/** A byte count in binary units (1 KiB is 1024 bytes), one decimal place, in the page language. */
export function formatBytes(n: number): string {
  let value = Math.max(0, n);
  let unit = 0;
  // Compare the rounded value, so 1023.96 KiB shows as 1.0 MiB, not 1,024.0 KiB.
  while (unit < SIZE_UNITS.length - 1 && Math.round(value * 10) / 10 >= 1024) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : 1;
  const shown = new Intl.NumberFormat(resolveLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  return `${shown} ${t(`size.${SIZE_UNITS[unit]}`)}`;
}

/** A stored ISO time as a date and time in the page language. */
export function formatTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return new Intl.DateTimeFormat(resolveLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(at);
}
