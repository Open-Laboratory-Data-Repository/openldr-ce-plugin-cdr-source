# What this plugin does

CDR source copies a laboratory source database to your OpenLDR server, checks each request in the copy, and lists the requests the check held back. A lab administrator uses it to bring a laboratory's past requests into OpenLDR.

This plugin reads one kind of laboratory source database, and it decodes only the sites it has a profile for. Today it has one profile: Tanzania. A site with no profile cannot be checked until one is added to the plugin. Check with the plugin's publisher that it fits your laboratory before you install it.

The server does the work. You can leave the page while a copy or a check runs.

## What you need

- OpenLDR CE that can run plugin copies and checks. If the Processing tab says this OpenLDR cannot run checks yet, upgrade OpenLDR.
- A SQL Server connector for the lab system's database. If the site has an old OpenLDR v1 repository, a second SQL Server connector for it.
- Each connector allowed for this plugin: in Settings, then Connectors, open the connector's row menu and choose Plugin access.
- The `lab_admin` role, to open the plugin's page.

A source copy holds the lab system's records, which are imported. A reference copy holds OpenLDR v1's records, which the check compares them with. Each connector holds one copy. On the Sources tab, select **Choose connector** in the page menu to find an existing copy or start one on an unused connector.

## First steps

1. **Before you start.** An admin adds the connectors and allows this plugin to read each one.
2. **Copy the lab system.** On the Sources tab, open the dots menu on the tab line, select **New copy**, choose the lab system's connector and **Source: the lab system’s database, to import**, then select **Start copy** in the sheet's menu.
3. **Copy OpenLDR v1.** Do the same with the old repository's connector and **Reference: OpenLDR v1, to compare**, and type the **Request id prefix**. Skip this when the site has none.
4. **Run a check.** On the Processing tab, choose the source copy under **Source**, and the reference copy or **This site has no reference** under **Reference**. Open **Check settings** in the page menu, fill in the laboratory's details, then select **Start check** in the sheet's menu.
5. **Read the counts.** Read, Saved, Held back and Failed count the requests, and the breakdown says what the check found.
6. **Work through held requests.** On the Feedback tab, choose a reason, open a request, and read its findings and how it compares with the reference. Differences come first.
7. **Share what was held.** Each export in the dots menu saves a CSV file. These files hold patient values.
8. **When something stops.** A copy that loses its link, or a check that hits a database fault, waits and tries again by itself. A check stops as failed after 5 tries. Fix the cause, then select **Start again**.
9. **After a fix to the plugin.** If the fix changes how requests are decoded or which rules hold them, select **Start again** on the Processing tab. The check runs over the same copy, and the source is not read. If the fix changes what the plugin copies, a check refuses the copy until it is read again. Select **Read again** in the copy's row menu. The page asks which sets will be read again from the start; select **Read again** to confirm. Only the sets whose statements changed are emptied and read from the source again, which for a large database can take hours or days.

## What the counts mean

The counts cover the whole source. A Laboratory picker appears above them only when OpenLDR reports counts for each testing laboratory. It opens a searchable sheet, on desktop or phone. All laboratories shows the totals of the whole source. Unassigned laboratory keeps requests without a testing laboratory code separate. The summary export always covers the whole source.

| Count | What it means for the request |
|-------|-------------------------------|
| Read | The check has read it from the source copy. |
| Saved | It passed and is saved in OpenLDR. |
| Held back | It is not saved. It is kept, with why, on the Feedback tab. |
| Failed | The plugin could not decode it. It is listed on the Feedback tab with an error code. |

## The full guide

The Guide tab on the plugin's page has every task step by step, in English, French and Portuguese. It follows the language of the studio.
