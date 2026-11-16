import type { Guide } from './types';

// Le guide en français. Mêmes sections, mêmes blocs et mêmes citations que en.ts, dans le même
// ordre. Chaque citation `ui` est le texte de la page pour ce contrôle (i18n.ts).

export const fr: Guide = {
  title: 'Ce que fait cette page',
  summary: 'Cette page copie une base de données source de laboratoire sur ce serveur, vérifie chaque demande de la copie et liste les demandes que la vérification a retenues. Un administrateur de laboratoire s’en sert pour faire entrer dans OpenLDR les demandes passées d’un laboratoire. Le serveur fait le travail : vous pouvez quitter la page pendant une copie ou une vérification.',
  tasksLabel: 'Tâches',
  resultLabel: 'Résultat attendu :',
  sections: [
    {
      id: 'before',
      title: 'Avant de commencer',
      lead: 'Un administrateur prépare ceci une fois dans le studio. Il vous faut le rôle lab_admin pour ouvrir cette page.',
      blocks: [
        { para: ['Ce plugin lit un seul type de base de données source de laboratoire, et il ne décode que les sites pour lesquels il a un profil. Il en a un aujourd’hui : ', { ui: 'check.site.tanzania' }, '. Un site sans profil ne peut pas être vérifié tant qu’un profil n’a pas été ajouté au plugin.'] },
        { steps: [
          ['Ajoutez un connecteur SQL Server pour la base du système du laboratoire. La copie du système du laboratoire le lit.'],
          ['Si le site a un ancien entrepôt, ajoutez aussi un connecteur SQL Server pour lui. La copie OpenLDR v1 le lit.'],
          ['Ouvrez ', { studio: 'Paramètres' }, ', puis ', { studio: 'Connecteurs' }, '.'],
          ['Dans le menu de la ligne de chaque connecteur, choisissez ', { studio: 'Accès des plugins' }, ' et autorisez ce plugin.'],
        ] },
        { result: ['les connecteurs sont proposés sous ', { ui: 'source.label' }, ' quand vous lancez une nouvelle copie.'] },
        { para: ['Chaque connecteur contient une copie. Pour recopier une base sur le même connecteur, supprimez d’abord sa copie.'] },
      ],
    },
    {
      id: 'copy-source',
      title: 'Copier le système du laboratoire',
      lead: 'Commencez par là. Une vérification a besoin d’une copie du système du laboratoire terminée.',
      blocks: [
        { steps: [
          ['Ouvrez l’onglet ', { ui: 'tab.copy' }, '.'],
          ['Ouvrez le menu à trois points au bout de la ligne des onglets et choisissez ', { ui: 'copy.new' }, '.'],
          ['Sous ', { ui: 'source.label' }, ', choisissez le connecteur de la base du système du laboratoire.'],
          ['Sous ', { ui: 'options.role' }, ', choisissez ', { ui: 'options.role.source' }, '.'],
          ['Laissez ', { ui: 'options.dataDb' }, ', ', { ui: 'options.globalDb' }, ' et ', { ui: 'options.dictDb' }, ' vides pour garder les noms par défaut du plugin, ou saisissez les noms de votre site.'],
          ['Pour tester d’abord la connexion, ouvrez le menu à trois points en haut du panneau et choisissez ', { ui: 'source.check' }, '.'],
          ['Ouvrez le menu à trois points en haut du panneau et choisissez ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['le panneau se ferme et la copie apparaît comme une ligne du tableau. Son ', { ui: 'copy.col.status' }, ' passe à ', { ui: 'copy.status.running' }, ', puis à ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['Copier une grande base peut prendre des heures, voire des jours. Vous pouvez fermer la page, la copie continue. Pour voir chaque ensemble de lignes que lit la copie, ouvrez le menu à trois points de la ligne et choisissez ', { ui: 'copy.open' }, '.'] },
        { para: ['Pour retrouver une copie existante, ouvrez le menu de la page et choisissez ', { ui: 'copy.connectors' }, ', puis son connecteur. Ce sélecteur permet aussi de lancer une copie sur un connecteur inutilisé.'] },
      ],
    },
    {
      id: 'copy-reference',
      title: 'Copier OpenLDR v1',
      lead: 'OpenLDR v1 est l’ancien entrepôt. Sa copie contient les mêmes demandes, et la vérification compare avec elle chaque demande du système du laboratoire. Passez cette tâche si le site n’a pas d’ancien entrepôt.',
      blocks: [
        { steps: [
          ['Dans l’onglet ', { ui: 'tab.copy' }, ', ouvrez le menu à trois points de la ligne des onglets et choisissez ', { ui: 'copy.new' }, '.'],
          ['Sous ', { ui: 'source.label' }, ', choisissez le connecteur de l’ancien entrepôt.'],
          ['Sous ', { ui: 'options.role' }, ', choisissez ', { ui: 'options.role.reference' }, '.'],
          ['Laissez ', { ui: 'options.v1Db' }, ' vide pour garder le nom par défaut du plugin, ou saisissez le nom.'],
          ['Dans ', { ui: 'options.requestIdPrefix' }, ', saisissez le début des identifiants de demande à copier, par exemple ', { code: 'ABC' }, '.'],
          ['Ouvrez le menu à trois points en haut du panneau et choisissez ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['une nouvelle ligne affiche ', { ui: 'options.role.reference' }, ' dans la colonne ', { ui: 'copy.col.kind' }, '.'] },
        { para: ['Si le site n’a pas de référence, choisissez ', { ui: 'check.noReference' }, ' au moment de la vérification. Rien n’est alors comparé, et une demande qui n’est pas retenue reçoit l’étiquette ', { ui: 'label.unchecked' }, '.'] },
      ],
    },
    {
      id: 'run-check',
      title: 'Lancer une vérification',
      lead: 'La vérification lit une copie du système du laboratoire terminée et fait décoder chaque demande par le plugin. Elle enregistre les demandes qui passent et retient les autres.',
      blocks: [
        { steps: [
          ['Ouvrez l’onglet ', { ui: 'tab.check' }, '.'],
          ['Sous ', { ui: 'check.source' }, ', choisissez la copie du système du laboratoire. Seules les copies terminées sont proposées.'],
          ['Ouvrez le menu à trois points de la ligne des onglets et choisissez ', { ui: 'check.settings' }, '.'],
          ['Sous ', { ui: 'check.reference' }, ', choisissez la copie OpenLDR v1, ou ', { ui: 'check.noReference' }, '.'],
          ['Sous ', { ui: 'check.opt.site' }, ', choisissez le profil de votre site. La page ne propose que les profils que le plugin connaît.'],
          ['Saisissez le ', { ui: 'check.opt.labCode' }, '. Le ', { ui: 'check.opt.labName' }, ' est facultatif.'],
          ['Dans ', { ui: 'check.opt.tz' }, ', saisissez le décalage du laboratoire par rapport à UTC, par exemple ', { code: '+03:00' }, '.'],
          ['Vérifiez que ', { ui: 'check.opt.requestIdPrefix' }, ' est le préfixe avec lequel la copie OpenLDR v1 a été faite. La page le remplit quand vous choisissez cette copie.'],
          ['Ouvrez le menu à trois points en haut du panneau et choisissez ', { ui: 'check.start' }, '.'],
        ] },
        { result: ['la ligne d’état affiche ', { ui: 'check.status.running' }, ' et le nombre de demandes lues, puis ', { ui: 'check.status.completed' }, '.'] },
        { para: ['Si l’ancien entrepôt écrit le lieu de soins en commençant par le district, choisissez ', { ui: 'check.poc.district_facility_ward' }, ' sous ', { ui: 'check.opt.pocFormat' }, ' avant de lancer.'] },
        { para: ['Pour arrêter une vérification, ouvrez le menu à trois points de la ligne des onglets et choisissez ', { ui: 'check.stop' }, '. Elle s’arrête après la page de demandes en cours de lecture.'] },
        { para: ['Une fois la vérification arrêtée, terminée ou en échec, le menu propose ', { ui: 'check.restart' }, ' à la place de ', { ui: 'check.start' }, '. La vérification repasse sur la même copie du système du laboratoire, avec les options du formulaire. La base source n’est pas relue. Une demande qui passe cette fois est enregistrée et quitte la liste des retenues.'] },
      ],
    },
    {
      id: 'read-counts',
      title: 'Lire les compteurs',
      lead: 'Les chiffres concernent le laboratoire exécutant choisi, ou toute la source lorsque Tous les laboratoires est sélectionné.',
      blocks: [
        { para: ['Ouvrez ', { ui: 'check.lab.label' }, ' pour rechercher et choisir un laboratoire exécutant sur ordinateur ou téléphone. Choisissez ', { ui: 'check.lab.all' }, ' pour les totaux de la source. ', { ui: 'check.lab.unassigned' }, ' regroupe les demandes sans code de laboratoire exécutant. Si cette vérification ne contient pas de ventilation par laboratoire, la page affiche uniquement les totaux de la source.'] },
        { terms: [
          { term: [{ ui: 'check.count.read' }], text: ['Le nombre de demandes que la vérification a lues dans la copie du système du laboratoire jusqu’ici.'] },
          { term: [{ ui: 'check.count.saved' }], text: ['Ces demandes sont passées et sont enregistrées dans OpenLDR.'] },
          { term: [{ ui: 'check.count.held' }], text: ['Ces demandes ne sont pas enregistrées. Chacune est gardée, avec son motif, dans l’onglet ', { ui: 'tab.held' }, '.'] },
          { term: [{ ui: 'check.count.failed' }], text: ['Le plugin n’a pas pu décoder ces demandes. Chacune figure dans l’onglet ', { ui: 'tab.held' }, ' avec un code d’erreur.'] },
        ] },
        { para: ['La ', { ui: 'check.labelsHeading' }, ' classe les demandes selon ce que la vérification a trouvé :'] },
        { terms: [
          { term: [{ ui: 'label.passed' }], text: ['Les règles n’ont trouvé aucune erreur, et la demande correspond à la référence.'] },
          { term: [{ ui: 'label.unchecked' }], text: ['Les règles n’ont trouvé aucune erreur, mais aucune demande de référence n’a été trouvée pour la comparer.'] },
          { term: [{ ui: 'label.held_rules' }], text: ['Les règles du plugin ont trouvé une erreur dans la demande.'] },
          { term: [{ ui: 'label.held_check' }], text: ['La demande diffère de la référence.'] },
          { term: [{ ui: 'label.held_both' }], text: ['Les règles ont trouvé une erreur, et la demande diffère de la référence.'] },
          { term: [{ ui: 'label.other' }], text: ['Les autres étiquettes, comptées ensemble.'] },
        ] },
      ],
    },
    {
      id: 'held',
      title: 'Traiter les demandes retenues',
      lead: 'Faites-le après une vérification, pour voir pourquoi chaque demande a été retenue.',
      blocks: [
        { steps: [
          ['Ouvrez l’onglet ', { ui: 'tab.held' }, '.'],
          ['Dans la première liste au-dessus du tableau, choisissez la copie du système du laboratoire.'],
          ['Pour ne voir qu’un motif, choisissez-le dans la seconde liste, par exemple ', { ui: 'label.held_check' }, ' ou ', { ui: 'held.filter.error' }, '.'],
          ['Choisissez un identifiant dans la colonne ', { ui: 'held.col.request' }, '.'],
          ['Lisez les ', { ui: 'held.findings' }, '. Chacun a une gravité, un message et les valeurs relevées.'],
          ['Lisez ', { ui: 'held.check' }, '. Les champs qui diffèrent viennent en premier.'],
          ['Pour masquer les champs identiques, cochez ', { ui: 'held.onlyDiff' }, '.'],
        ] },
        { result: ['le panneau montre pourquoi la demande a été retenue et où elle diffère de la référence. Fermez le panneau pour revenir à la même ligne.'] },
        { para: ['Sous ', { ui: 'held.results' }, ', chaque résultat d’analyse est comparé de la même façon, les différences en premier. Pendant une vérification, la liste se relit d’elle-même. Pour la relire tout de suite, ouvrez le menu à trois points de la ligne des onglets et choisissez ', { ui: 'held.refresh' }, '.'] },
      ],
    },
    {
      id: 'share',
      title: 'Partager les retenues',
      lead: 'Chaque export enregistre un fichier CSV. Ouvrez le menu à trois points, choisissez l’export et gardez le fichier.',
      blocks: [
        { terms: [
          { term: [{ ui: 'export.summary' }], text: ['Dans le menu de l’onglet ', { ui: 'tab.check' }, '. Les quatre compteurs, la répartition, le statut, les heures de début et de fin, les deux copies et les options de la vérification. Cet export couvre toujours toute la source, même si un seul laboratoire est sélectionné.'] },
          { term: [{ ui: 'export.list' }], text: ['Dans le menu de l’onglet ', { ui: 'tab.held' }, '. Une ligne par demande retenue pour le motif choisi : l’identifiant, le motif, le code d’erreur et le moment où elle a été retenue.'] },
          { term: [{ ui: 'export.page' }], text: ['Dans le menu de l’onglet ', { ui: 'tab.held' }, '. Les constats des demandes de la page affichée, avec seulement les champs et les résultats qui diffèrent.'] },
          { term: [{ ui: 'export.all' }], text: ['Dans le menu de l’onglet ', { ui: 'tab.held' }, '. La même chose pour toutes les demandes retenues du motif choisi. Au-delà de 50 000 demandes, la page demande d’abord. Choisissez ', { ui: 'export.bigYes' }, ' pour continuer, ou ', { ui: 'copy.cancel' }, ' pour arrêter. Pendant la lecture, le menu à trois points propose ', { ui: 'export.cancel' }, '. Choisissez-le pour arrêter. Rien n’est alors enregistré.'] },
          { term: [{ ui: 'export.request' }], text: ['Dans le menu à trois points d’une demande ouverte. Ses constats, et tous ses champs et résultats, y compris les identiques.'] },
        ] },
        { para: ['Ces fichiers contiennent des données de patients. Gardez-les comme tout dossier de patient, et ne les partagez qu’avec les personnes autorisées à les voir.'] },
        { para: ['Si le menu ne propose aucun export, cet OpenLDR ne sait pas encore enregistrer de fichiers.'] },
      ],
    },
    {
      id: 'stops',
      title: 'Quand quelque chose s’arrête',
      lead: 'La plupart des arrêts se règlent d’eux-mêmes. La page dit lesquels.',
      blocks: [
        { terms: [
          { term: [{ ui: 'copy.status.waiting' }], text: ['La copie a perdu sa connexion à la source. Elle attend et réessaie d’elle-même, et la ligne affiche le nombre d’essais. Si l’attente dure, demandez à un administrateur de lancer ', { studio: 'Diagnostiquer' }, ' sur le connecteur.'] },
          { term: [{ ui: 'copy.status.failed' }], text: ['La ligne affiche la dernière erreur. Corrigez la cause, puis ouvrez le menu à trois points de la ligne et choisissez ', { ui: 'copy.readAgain' }, '. La copie reprend là où elle s’est arrêtée. Elle ne relit pas les ensembles déjà terminés.'] },
          { term: [{ ui: 'copy.status.completedSkipped' }], text: ['Certaines clés n’ont pas pu être lues. Elles sont réessayées à la fin de chaque passage et à chaque lancement de la copie. Pour les réessayer tout de suite, choisissez ', { ui: 'copy.readAgain' }, ' dans le menu de la ligne. Seules ces clés sont relues depuis la source.'] },
          { term: [{ ui: 'check.status.waiting' }], text: ['Le serveur a eu une erreur de base de données. La vérification attend et relit la même page, jusqu’à 5 fois. Vous n’avez rien à faire.'] },
          { term: [{ ui: 'check.status.failed' }], text: ['L’erreur a persisté après 5 essais, et la vérification s’est arrêtée. La ligne d’état affiche la dernière erreur. Corrigez la cause, puis choisissez ', { ui: 'check.restart' }, '.'] },
          { term: ['Le serveur a redémarré'], text: ['Vous n’avez rien à faire. Une copie reprend d’elle-même, et une vérification repart après deux minutes environ.'] },
          { term: [{ ui: 'check.startError' }], text: ['Le serveur a refusé le lancement, et la ligne dit pourquoi. Une vérification ne démarre que sur une copie terminée. Après une mise à jour du plugin qui change ce que lit la copie, il faut d’abord relire la copie. Voir ', { see: 'after-fix', text: 'Après une correction du plugin' }, '.'] },
          { term: [{ ui: 'run.actionError' }], text: ['Une copie ne peut être ni relue ni supprimée pendant qu’une vérification tourne sur elle. Attendez la fin de la vérification, ou arrêtez-la dans l’onglet ', { ui: 'tab.check' }, '.'] },
          { term: [{ ui: 'check.noOps' }], text: ['Demandez à un administrateur de mettre OpenLDR à jour.'] },
          { term: [{ ui: 'copy.allTaken' }], text: ['Le menu ne propose alors pas ', { ui: 'copy.new' }, '. Supprimez une copie, ou demandez à un administrateur d’autoriser un autre connecteur.'] },
        ] },
      ],
    },
    {
      id: 'after-fix',
      title: 'Après une correction du plugin',
      lead: 'Quand une nouvelle version du plugin corrige le décodage des demandes ou les règles qui les retiennent, relancez la vérification sur la même copie. La source n’est pas relue. Une nouvelle version qui change ce que copie le plugin, c’est autre chose : une vérification refuse la copie tant qu’elle n’a pas été relue depuis la source. Seuls les ensembles dont les instructions ont changé sont relus.',
      blocks: [
        { steps: [
          ['Demandez à un administrateur d’installer la nouvelle version du plugin.'],
          ['Ouvrez l’onglet ', { ui: 'tab.check' }, '.'],
          ['Sous ', { ui: 'check.source' }, ', choisissez la copie du système du laboratoire.'],
          ['Ouvrez le menu à trois points de la ligne des onglets et choisissez ', { ui: 'check.restart' }, '.'],
        ] },
        { result: ['la vérification repasse sur la même copie. Une demande qui passe maintenant est enregistrée.'] },
        { para: ['Si le lancement est refusé parce que la copie doit être relue, ouvrez l’onglet ', { ui: 'tab.copy' }, '. Dans le menu à trois points de la ligne, choisissez ', { ui: 'copy.readAgain' }, '. La page demande ', { ui: 'copy.rereadTitle' }, ' et liste les ensembles dont les instructions ont changé. Choisissez ', { ui: 'copy.rereadYes' }, ' pour confirmer. Cela supprime les lignes copiées de ces ensembles et les relit depuis la source. Pour une grande base, cela peut prendre des heures, voire des jours. Quand la copie affiche ', { ui: 'copy.status.completed' }, ', relancez la vérification.'] },
      ],
    },
  ],
};
