import type { Guide } from './types';

// The guide in English. fr.ts and pt.ts have the same sections, blocks and quotes, in the same
// order. Each `ui` quote is the page's own string for that control (i18n.ts).

export const en: Guide = {
  title: 'What this page does',
  summary: 'This page reads a laboratory’s source databases to this server, checks each request, and lists the requests the check held back. A lab administrator uses it to bring a laboratory’s past requests into OpenLDR. The server does the work, so you can leave the page while a source is read or a check runs.',
  tasksLabel: 'Tasks',
  resultLabel: 'Expected result:',
  sections: [
    {
      id: 'before',
      title: 'Before you start',
      lead: 'An admin sets these up in the studio once. You need the lab_admin role to open this page.',
      blocks: [
        { para: ['This plugin reads one kind of laboratory source database, and it decodes only the sites it has a profile for. Today it has one profile: ', { ui: 'check.site.tanzania' }, '. A site with no profile cannot be checked until one is added to the plugin.'] },
        { steps: [
          ['Add a SQL Server connector for each lab system’s database, and one for an OpenLDR v1 database you want to import. Each becomes a source.'],
          ['If the site has an old repository, add a SQL Server connector for it too. It becomes the reference.'],
          ['Open ', { studio: 'Settings' }, ', then ', { studio: 'Connectors' }, '.'],
          ['In the row menu of each connector, choose ', { studio: 'Plugin access' }, ' and allow this plugin.'],
        ] },
        { result: ['the connectors are offered under ', { ui: 'source.label' }, ' when you add a source or reference.'] },
        { para: ['Each connector holds one source or reference. To start over on a connector, remove what it holds first.'] },
      ],
    },
    {
      id: 'copy-source',
      title: 'Add a source',
      lead: 'Do this first. A check needs a finished source.',
      blocks: [
        { steps: [
          ['Open the ', { ui: 'tab.copy' }, ' tab.'],
          ['Open the dots menu at the right end of the tab line and select ', { ui: 'copy.new' }, '.'],
          ['Under ', { ui: 'source.label' }, ', choose the connector for the lab system’s database.'],
          ['Under ', { ui: 'options.role' }, ', choose ', { ui: 'options.role.source' }, '. Under ', { ui: 'options.kind' }, ', choose ', { ui: 'options.kind.labSystem' }, '.'],
          ['Leave ', { ui: 'options.dataDb' }, ', ', { ui: 'options.globalDb' }, ' and ', { ui: 'options.dictDb' }, ' empty to use the plugin’s default names, or type the names your site uses.'],
          ['To test the link first, open the dots menu at the top of the sheet and select ', { ui: 'source.check' }, '.'],
          ['Open the dots menu at the top of the sheet and select ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['the sheet closes and the source is a row in the table. Its ', { ui: 'copy.col.status' }, ' goes to ', { ui: 'copy.status.running' }, ', then to ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['A large database can take hours or days to read. You can close the page, and the reading carries on. To see each set of rows it reads, open the row’s dots menu and select ', { ui: 'copy.open' }, '.'] },
        { para: ['Add one source for each lab system of the site. Each is compared with the site’s one reference.'] },
      ],
    },
    {
      id: 'copy-v1',
      title: 'Add an OpenLDR v1 source',
      lead: 'Use this to import from an OpenLDR v1 database itself. An OpenLDR v1 source is not compared with anything. A site with a reference cannot have one. Skip this task if the site has a reference.',
      blocks: [
        { steps: [
          ['Open the ', { ui: 'tab.copy' }, ' tab.'],
          ['Open the dots menu at the right end of the tab line and select ', { ui: 'copy.new' }, '.'],
          ['Under ', { ui: 'source.label' }, ', choose the connector for the OpenLDR v1 database.'],
          ['Under ', { ui: 'options.role' }, ', choose ', { ui: 'options.role.source' }, '. Under ', { ui: 'options.kind' }, ', choose ', { ui: 'options.kind.openldrV1' }, '. If it cannot be chosen, the line under it says why.'],
          ['Leave ', { ui: 'options.database' }, ' empty to use ', { code: 'OpenLDRData' }, ', or type the name of the database.'],
          ['Both tables are read by default. Turn off ', { ui: 'options.hasPatients' }, ' or ', { ui: 'options.hasAst' }, ' when the database has no such table.'],
          ['Open the dots menu at the top of the sheet and select ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['the sheet closes and the source is a row in the table. Its ', { ui: 'copy.col.kind' }, ' shows ', { ui: 'options.kind.openldrV1' }, ', and its ', { ui: 'copy.col.status' }, ' goes to ', { ui: 'copy.status.running' }, ', then to ', { ui: 'copy.status.completed' }, '.'] },
        { para: ['If the read fails because a table is missing, the row shows the error and this line: ', { ui: 'copy.v1ReadHint' }, ' A source cannot be changed once it is added. Open the row’s dots menu and select ', { ui: 'copy.delete' }, ', then add the source again with the switch off.'] },
        { para: ['A check on this source does not compare it, so a request that passes is labelled ', { ui: 'label.unchecked' }, '. A request with its dates out of order is held back. It is listed on the ', { ui: 'tab.held' }, ' tab, with a finding that names the dates.'] },
      ],
    },
    {
      id: 'copy-reference',
      title: 'Add the reference',
      lead: 'The reference is OpenLDR v1, the old repository. It holds the same requests, and the check compares each source’s requests with it. Skip this task if the site has no old repository.',
      blocks: [
        { steps: [
          ['On the ', { ui: 'tab.copy' }, ' tab, open the dots menu on the tab line and select ', { ui: 'copy.new' }, '.'],
          ['Under ', { ui: 'source.label' }, ', choose the connector for the old repository.'],
          ['Under ', { ui: 'options.role' }, ', choose ', { ui: 'options.role.reference' }, '. Under ', { ui: 'options.kind' }, ', ', { ui: 'options.kind.openldrV1' }, ' is the only choice.'],
          ['Leave ', { ui: 'options.v1Db' }, ' empty to use the plugin’s default name, or type the name.'],
          ['In ', { ui: 'options.requestIdPrefix' }, ', type the start of the request ids to read, such as ', { code: 'ABC' }, '.'],
          ['Open the dots menu at the top of the sheet and select ', { ui: 'copy.start' }, '.'],
        ] },
        { result: ['a new row shows ', { ui: 'check.reference' }, ' under ', { ui: 'copy.col.role' }, '.'] },
        { para: ['A site has at most one reference. If ', { ui: 'options.role.reference' }, ' cannot be chosen, the line under it says why. Without a reference, nothing is compared, and a request that is not held back is labelled ', { ui: 'label.unchecked' }, '. A site with an OpenLDR v1 source cannot have a reference.'] },
      ],
    },
    {
      id: 'run-check',
      title: 'Run a check',
      lead: 'The check reads a finished source and has the plugin decode each request. It saves the requests that pass and holds back the rest.',
      blocks: [
        { steps: [
          ['Open the ', { ui: 'tab.check' }, ' tab.'],
          ['Under ', { ui: 'check.source' }, ', choose the source. Only finished sources are offered. You can choose another one while a check runs, to see its check.'],
          ['Under it, ', { ui: 'check.reference' }, ' names the site’s reference. With none, it says ', { ui: 'check.referenceNone' }, ' You do not choose the reference: every check uses the site’s one reference.'],
          ['Open the dots menu on the tab line and select ', { ui: 'check.settings' }, '.'],
          ['Under ', { ui: 'check.opt.site' }, ', choose your site’s profile. The page offers only the profiles the plugin has.'],
          ['Type the ', { ui: 'check.opt.labCode' }, '. The ', { ui: 'check.opt.labName' }, ' is optional.'],
          ['In ', { ui: 'check.opt.tz' }, ', type the laboratory’s offset from UTC, such as ', { code: '+03:00' }, '.'],
          ['Check that ', { ui: 'check.opt.requestIdPrefix' }, ' is the prefix the reference was read with. The page fills it in from the reference.'],
          ['Open the dots menu at the top of the sheet and select ', { ui: 'check.start' }, '.'],
        ] },
        { result: ['the status line shows ', { ui: 'check.status.running' }, ' and how many requests are read, then ', { ui: 'check.status.completed' }, '.'] },
        { para: ['For an OpenLDR v1 source, the page says ', { ui: 'check.v1NotCompared' }, ' where the reference would be, and the settings ask for the ', { ui: 'check.opt.tz' }, ' only.'] },
        { para: ['If the old repository writes the place of care with the district first, choose ', { ui: 'check.poc.district_facility_ward' }, ' under ', { ui: 'check.opt.pocFormat' }, ' before you start.'] },
        { para: ['To stop a check, open the dots menu on the tab line and select ', { ui: 'check.stop' }, '. It stops after the page of requests it is reading.'] },
        { para: ['Once a check has stopped, finished or failed, the menu offers ', { ui: 'check.restart' }, ' in place of ', { ui: 'check.start' }, '. It runs the check again over the same source, with the options in the form. The source database is not read again. A request that passes this time is saved and leaves the held list.'] },
      ],
    },
    {
      id: 'read-counts',
      title: 'Read the counts',
      lead: 'The counts cover the whole source, or one laboratory when you choose one.',
      blocks: [
        { para: ['A ', { ui: 'check.lab.label' }, ' picker appears above the counts only when OpenLDR reports counts for each laboratory. Tap it to find and select a laboratory on desktop or phone. Choose ', { ui: 'check.lab.all' }, ' for the totals of the whole source. ', { ui: 'check.lab.unassigned' }, ' keeps requests with no laboratory code separate. Without those counts, the page shows the totals of the whole source and no picker.'] },
        { terms: [
          { term: [{ ui: 'check.count.read' }], text: ['The check has read this many requests from the source so far.'] },
          { term: [{ ui: 'check.count.saved' }], text: ['These requests passed and are saved in OpenLDR.'] },
          { term: [{ ui: 'check.count.held' }], text: ['These requests are not saved. Each is kept, with why, on the ', { ui: 'tab.held' }, ' tab.'] },
          { term: [{ ui: 'check.count.failed' }], text: ['The plugin could not decode these requests. Each is listed on the ', { ui: 'tab.held' }, ' tab with an error code.'] },
        ] },
        { para: ['The ', { ui: 'check.labelsHeading' }, ' sorts the requests by what the check found:'] },
        { terms: [
          { term: [{ ui: 'label.passed' }], text: ['The rules found no error, and the request matches the reference.'] },
          { term: [{ ui: 'label.unchecked' }], text: ['The rules found no error, but no reference request was found to compare it with.'] },
          { term: [{ ui: 'label.held_rules' }], text: ['The plugin’s rules found an error in the request.'] },
          { term: [{ ui: 'label.held_check' }], text: ['The request differs from the reference.'] },
          { term: [{ ui: 'label.held_both' }], text: ['The rules found an error, and the request differs from the reference.'] },
          { term: [{ ui: 'label.other' }], text: ['Any further labels, counted together.'] },
        ] },
      ],
    },
    {
      id: 'held',
      title: 'Work through held requests',
      lead: 'Do this after a check, to see why each request was held back.',
      blocks: [
        { steps: [
          ['Open the ', { ui: 'tab.held' }, ' tab.'],
          ['In the first list above the table, choose the source.'],
          ['To see one reason only, choose it in the second list, such as ', { ui: 'label.held_check' }, ' or ', { ui: 'held.filter.error' }, '. When OpenLDR counts by laboratory, a third list, ', { ui: 'check.lab.label' }, ', shows one laboratory’s requests.'],
          ['Select a request id in the ', { ui: 'held.col.request' }, ' column.'],
          ['Read the ', { ui: 'held.findings' }, '. Each has a severity, a message and the values it saw.'],
          ['Read ', { ui: 'held.check' }, '. The fields that differ come first.'],
          ['To hide the fields that are the same, tick ', { ui: 'held.onlyDiff' }, '.'],
        ] },
        { result: ['the sheet shows why the request was held and where it differs from the reference. Close the sheet to go back to the same row.'] },
        { para: ['Under ', { ui: 'held.results' }, ', each test result is compared the same way, differences first. While a check runs, the list is read again by itself. To read it again now, open the dots menu on the tab line and select ', { ui: 'held.refresh' }, '.'] },
      ],
    },
    {
      id: 'share',
      title: 'Share what was held',
      lead: 'Each export saves a CSV file. Open the dots menu, select the export, and keep the file. The exports of held requests follow the lists above the table. With a laboratory chosen, the file name holds its code.',
      blocks: [
        { terms: [
          { term: [{ ui: 'export.summary' }], text: ['In the ', { ui: 'tab.check' }, ' tab’s menu. The four counts, the breakdown, the status, the start and finish times, the source, the reference and the check options. This export always covers the whole source, even when one laboratory is selected. When OpenLDR counts by laboratory, it adds one row for each laboratory.'] },
          { term: [{ ui: 'export.list' }], text: ['In the ', { ui: 'tab.held' }, ' tab’s menu. One row per held request under the reason and laboratory you chose: the request id, why, the error code and when it was held.'] },
          { term: [{ ui: 'export.page' }], text: ['In the ', { ui: 'tab.held' }, ' tab’s menu. The findings of the requests on the page you see, with only the fields and results that differ.'] },
          { term: [{ ui: 'export.all' }], text: ['In the ', { ui: 'tab.held' }, ' tab’s menu. The same, for every held request under the reason and laboratory you chose. Above 50,000 requests the page asks first. Select ', { ui: 'export.bigYes' }, ' to go on, or ', { ui: 'copy.cancel' }, ' to stop. While the export reads, the dots menu offers ', { ui: 'export.cancel' }, '. Select it to stop. Nothing is saved then.'] },
          { term: [{ ui: 'export.request' }], text: ['In the dots menu of an open request. Its findings and every field and result, the same ones included.'] },
        ] },
        { para: ['These files hold patient values. Keep them as you keep any patient record, and share them only with people allowed to see them.'] },
        { para: ['If the menu offers no export, this OpenLDR cannot save files yet.'] },
      ],
    },
    {
      id: 'stops',
      title: 'When something stops',
      lead: 'Most stops clear by themselves. The page says which.',
      blocks: [
        { terms: [
          { term: [{ ui: 'copy.status.waiting' }], text: ['The reading lost its link to the database. It waits and tries again by itself, and the row shows the tries so far. If it waits a long time, ask an admin to run ', { studio: 'Diagnose' }, ' on the connector.'] },
          { term: [{ ui: 'copy.status.failed' }], text: ['The row shows the last error. Fix the cause, then open the row’s dots menu and select ', { ui: 'copy.readAgain' }, '. The reading carries on from where it stopped. It does not read finished sets again.'] },
          { term: [{ ui: 'copy.status.completedSkipped' }], text: ['Some keys could not be read. They are tried again at the end of each pass and each time the reading starts. To try them now, select ', { ui: 'copy.readAgain' }, ' in the row’s menu. Only those keys are read again from the database.'] },
          { term: [{ ui: 'check.status.waiting' }], text: ['The server had a database fault. The check waits and tries the same page again, up to 5 times. You need do nothing.'] },
          { term: [{ ui: 'check.status.failed' }], text: ['The fault did not clear after 5 tries, and the check stopped. The status line shows the last error. Fix the cause, then select ', { ui: 'check.restart' }, '.'] },
          { term: ['The server restarted'], text: ['You need do nothing. A reading carries on by itself, and a check picks up again after about two minutes.'] },
          { term: [{ ui: 'check.startError' }], text: ['The server refused the start, and the line says why. A check starts only on a finished source, with a finished reference or none. After an upgrade of the plugin that changed what is read, the source must be read again first. See ', { see: 'after-fix', text: 'After a fix to the plugin' }, '.'] },
          { term: [{ ui: 'run.actionError' }], text: ['A source or the reference cannot be read again or removed while a check that uses it runs. Wait for the check to end, or stop it on the ', { ui: 'tab.check' }, ' tab.'] },
          { term: [{ ui: 'check.referencesMany' }], text: ['This happens only where references were added before a site could hold just one. The tab does not choose between them.'] },
          { term: [{ ui: 'check.noOps' }], text: ['Ask an admin to upgrade OpenLDR.'] },
          { term: [{ ui: 'copy.allTaken' }], text: ['The menu still offers ', { ui: 'copy.new' }, ', but its sheet lists no connector. It says every allowed connector is in use. Remove one, or ask an admin to allow another connector.'] },
        ] },
      ],
    },
    {
      id: 'after-fix',
      title: 'After a fix to the plugin',
      lead: 'When a new version of the plugin fixes how requests are decoded or which rules hold them, run the check again over the same source. The source is not read again. A new version that changes what the plugin reads is different: a check refuses the source until it is read again from its database. Only the sets whose statements changed are read again.',
      blocks: [
        { steps: [
          ['Ask an admin to install the new version of the plugin.'],
          ['Open the ', { ui: 'tab.check' }, ' tab.'],
          ['Under ', { ui: 'check.source' }, ', choose the source.'],
          ['Open the dots menu on the tab line and select ', { ui: 'check.restart' }, '.'],
        ] },
        { result: ['the check runs again over the same source. A request that passes now is saved.'] },
        { para: ['If the start is refused because the source must be read again, open the ', { ui: 'tab.copy' }, ' tab. In the row’s dots menu, select ', { ui: 'copy.readAgain' }, '. The page asks ', { ui: 'copy.rereadTitle' }, ' and lists the sets whose statements changed. Select ', { ui: 'copy.rereadYes' }, ' to confirm. This deletes the rows read for those sets and reads them from the database again. For a large database that can take hours or days. When the source shows ', { ui: 'copy.status.completed' }, ', start the check again.'] },
      ],
    },
  ],
};
