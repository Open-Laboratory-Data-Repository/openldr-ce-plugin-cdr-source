# What this plugin does

CDR source reads a laboratory's source databases to your OpenLDR server, checks each request, and lists the requests the check held back. A lab administrator uses it to bring a laboratory's past requests into OpenLDR.

This plugin reads two kinds of laboratory source database, a lab system's and OpenLDR v1's. It decodes a lab system only for the sites it has a profile for. Today it has one profile: Tanzania. A lab-system site with no profile cannot be checked until one is added to the plugin. Check with the plugin's publisher that it fits your laboratory before you install it.

The server does the work. You can leave the page while a source is read or a check runs. Under a source's status, a bar shows how much of it has been read and, while it is read, a guess at the time left. Reading keeps up to 14 connections open to the lab system's database; on a busy production server, read outside working hours.

## What you need

- OpenLDR CE that can run plugin reads and checks. If the Processing tab says this OpenLDR cannot run checks yet, upgrade OpenLDR.
- A SQL Server connector for each lab system's database, and one for an OpenLDR v1 database you want to import. If the site has an old OpenLDR v1 repository to compare with, one more SQL Server connector for it.
- Each connector allowed for this plugin: in Settings, then Connectors, open the connector's row menu and choose Plugin access.
- The `lab_admin` role, to open the plugin's page.

Each connector is a **Source** or the **Reference**. A source holds records that are imported. Its kind is **Lab system** or **OpenLDR v1**. The reference holds the records of **OpenLDR v1**, the old repository, and each lab-system source is compared with it. A site has any number of sources and at most one reference. With no reference, requests are saved as not compared. An OpenLDR v1 source is not compared, and a site with a reference cannot have one. On the Sources tab, the page menu holds one item, **Add source or reference**. Its sheet asks for the connector, the **Role**, the **Kind**, then that kind's settings.

## First steps

1. **Before you start.** An admin adds the connectors and allows this plugin to read each one.
2. **Add a source.** On the Sources tab, open the dots menu on the tab line and select **Add source or reference**. Choose the lab system's connector, **Source** and **Lab system**, then select **Start reading** in the sheet's menu.
3. **Add an OpenLDR v1 source.** Skip this when the site has a reference. In the same sheet, choose the OpenLDR v1 database's connector, **Source** and **OpenLDR v1**. Leave **Database** empty to use OpenLDRData. Turn off **Patients table** or **ASTResults table** when the database has no such table, then select **Start reading** in the sheet's menu. If a read fails because a table is missing, remove the source from its row menu and add it again with that switch off.
4. **Add the reference.** Do the same with the old repository's connector and **Reference**, whose kind is **OpenLDR v1**, and type the **Request id prefix**. Skip this when the site has none.
5. **Run a check.** On the Processing tab, choose the source under **Source**. **Reference** shows the site's one reference, or says the site has none. Open **Check settings** in the page menu, fill in the laboratory's details, then select **Start check** in the sheet's menu. Each source has its own settings and its own **Laboratory code**. For an OpenLDR v1 source, **Reference** reads **Not applicable** and cannot be changed, and the settings ask for the **UTC offset** only, such as +02:00. The Breakdown says the source is not compared and lists only the requests held back.
6. **Read the counts.** Read, Saved, Held back and Failed count the requests, and the breakdown says what the check found.
7. **Work through held requests.** On the Feedback tab, choose a reason, and a **Laboratory** when OpenLDR counts by laboratory, open a request, and read its findings and, where it was compared, how it compares with the reference. Differences come first. For an OpenLDR v1 source, a request whose dates are out of order is held back, and it shows here with a finding that names the dates.
   To correct a field of a held request, open the dots menu of its sheet and select **Correct fields**. Change the values, give a reason, then select **Save and check again**. What was read from the source is not changed; the request is saved only if it now passes the rules. A person with the **Correct held requests** permission sees only the Feedback tab.
8. **Share what was held.** Each export in the dots menu saves a CSV file, and follows the lists above the table. With a laboratory chosen, the file name holds its code. While the check of that source runs, the page refuses these exports. These files hold patient values.
9. **When something stops.** A reading that loses its link, or a check that hits a database fault, waits and tries again by itself. A check stops as failed after 5 tries, or for another cause. Fix the cause, then select **Continue check** on the Processing tab: it carries on from where it stopped, with its counts kept. **Start again from the first request** begins anew.
10. **After a fix to the plugin.** If the fix changes how requests are decoded or which rules hold them, select **Start again** on the Processing tab. The check runs over the same source, and its database is not read. If the fix changes what the plugin reads, a check refuses the source until it is read again. Select **Read again** in the source's row menu. The page asks which sets will be read again from the start; select **Read again** to confirm. Only the sets whose statements changed are emptied and read from the source again, which for a large database can take hours or days.

## What the counts mean

The counts cover the whole source. A Laboratory picker appears above them only when OpenLDR reports counts for each laboratory. It opens a searchable sheet, on desktop or phone. All laboratories shows the totals of the whole source. Unassigned laboratory keeps requests without a laboratory code separate. The summary export always covers the whole source, and adds one row for each laboratory.

| Count | What it means for the request |
|-------|-------------------------------|
| Read | The check has read it from the source. |
| Saved | It passed and is saved in OpenLDR. |
| Held back | It is not saved. It is kept, with why, on the Feedback tab. A request registered with no tests is held back too: the source holds nothing to save for it. |
| Failed | The plugin could not decode it, or OpenLDR could not save it. A request that could not be decoded is listed on the Feedback tab with an error code. |

A saved request can still have findings that did not hold it back: a warning or a note. OpenLDR keeps them with the request, as two request attributes: `v1-flags` names the kinds of finding, and `v1-findings` holds each finding in full. Use them to find saved requests worth a second look.

## The full guide

The Guide tab on the plugin's page has every task step by step, in English, French and Portuguese. It follows the language of the studio.
