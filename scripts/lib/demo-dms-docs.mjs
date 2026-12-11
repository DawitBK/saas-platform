// The sample documents the public DMS demo keeps current: invented, harmless, and clearly marked as samples.
// A document's title is its identity: `npm run demo:dms` files only the titles the visitor's My Files does not list yet.

/** "December 2026": the month the monthly documents belong to. */
export const monthLabel = (now) => now.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'Africa/Addis_Ababa' });

/** Today as yyyy-mm-dd on the clock the demo's own audience lives by (the date field of the upload form). */
export const todayAddis = (now) => now.toLocaleDateString('en-CA', { timeZone: 'Africa/Addis_Ababa' });

/**
 * Two standing documents and four that belong to the current month. `folder` is the end of the folder's path and must match
 * exactly one folder the form offers under the demo organisation: a document is never filed somewhere merely close.
 */
export function sampleDocs(now = new Date()) {
  const month = monthLabel(now);
  const order = 4400 + now.getUTCMonth() * 7 + 3;
  return [
    {
      title: 'Vendor Services Agreement: Northwind Logistics',
      dept: 'Legal', type: 'AGREEMENT', classification: 'CONFIDENTIAL', folder: '/Legal/Contracts',
      description: 'Twelve-month logistics services agreement with Northwind Logistics, renewal terms and service levels.',
      keywords: 'vendor, logistics, agreement',
      body: 'Between Example Corp and Northwind Logistics. Term: 12 months. Monthly fee: 4,800. Service levels: next-day delivery for 95 percent of orders. Either party may end the agreement with 60 days notice.',
    },
    {
      title: 'Information Security Policy, version 3',
      dept: 'Information Technology', type: 'POLICY', classification: 'INTERNAL', folder: '/Information Technology/System Documentation',
      description: 'Third revision of the information security policy: access reviews, password rules and incident reporting.',
      keywords: 'policy, security, access review, incident',
      body: 'Version 3. Access to systems is reviewed every quarter. Passwords must be at least 12 characters. Any suspected incident is reported to the security desk within one hour. Owner: Information Technology.',
    },
    {
      title: `Monthly Finance Report: ${month}`,
      dept: 'Finance', type: 'REPORT', classification: 'CONFIDENTIAL', folder: '/Finance/Financial Reports',
      description: `Close of ${month}: revenue, operating costs and cash position against budget.`,
      keywords: 'finance, monthly report, budget',
      body: `${month} close. Revenue 3 percent above budget. Operating costs within plan. Cash position healthy. Two invoices carried to the next month pending approval.`,
    },
    {
      title: `Board Meeting Minutes: ${month}`,
      dept: 'Executive', type: 'BOARD', classification: 'RESTRICTED', folder: '/Executive/Board Minutes',
      description: `Minutes of the ${month} board meeting: budget, property and the audit plan.`,
      keywords: 'board, minutes, budget, audit',
      body: `Meeting of ${month}. Present: the full board. Decisions: the budget is approved; the lease for the new office is approved; the internal audit plan is accepted.`,
    },
    {
      title: `Purchase Order ${order}: Facilities Supplies`,
      dept: 'Procurement', type: 'PO', classification: 'INTERNAL', folder: '/Procurement/Purchase Orders',
      description: `Purchase order ${order} for facilities supplies for ${month}.`,
      keywords: 'purchase order, facilities, supplies',
      body: `Purchase order ${order}. Supplier: Contoso Office Supply. Items: cleaning supplies, stationery, kitchen stock. Approved by Procurement for ${month}.`,
    },
    {
      title: `Operations Incident Report: ${month}`,
      dept: 'Operations', type: 'INCIDENT', classification: 'INTERNAL', folder: '/Operations/Incident Reports',
      description: `Summary of the incidents on the operations floor in ${month} and what was done about each.`,
      keywords: 'operations, incident, summary',
      body: `${month}. One minor incident: a delayed dispatch caused by a scanner fault, resolved the same day. No injuries, no losses. The scanner was replaced.`,
    },
  ];
}

/** The date `days` after `iso` (yyyy-mm-dd), as yyyy-mm-dd: the response due date of a letter that needs an answer. */
export const addDays = (iso, days) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/**
 * Incoming letters, registered through the correspondence form: two standing, two that belong to the current month.
 * The subject is the identity, exactly as a document's title is. `dept` is the department's code in the form's list.
 */
export function sampleLetters(now = new Date()) {
  const month = monthLabel(now);
  return [
    {
      subject: 'Request for the 2026 import licence renewal documents',
      dept: 'LEG', priority: 'High', confidentiality: 'Internal', dueInDays: 14,
      person: 'Ato Bekele Alemu', org: 'Ministry of Trade', location: 'Example City, Exampleland', email: 'bekele.alemu@ministry.example.test',
      body: 'Please send the documents listed in our circular for the renewal of the import licence. The renewal period closes soon and late applications are not accepted.',
    },
    {
      subject: 'Quotation for the first-quarter freight contract',
      dept: 'PROC', priority: 'Normal', confidentiality: 'Internal', dueInDays: 21,
      person: 'Selam Tadesse', org: 'Contoso Logistics', location: 'Example City, Exampleland', email: 'selam.tadesse@contoso-logistics.example.test',
      body: 'We are pleased to send our quotation for the first-quarter freight contract: rates per route, transit times and payment terms are attached.',
    },
    {
      subject: `Withholding tax reconciliation notice: ${month}`,
      dept: 'FIN', priority: 'Normal', confidentiality: 'Confidential', dueInDays: 10,
      person: 'Hana Girma', org: 'Revenue Authority', location: 'Example City, Exampleland', email: 'hana.girma@revenue.example.test',
      body: `This notice asks for the withholding tax reconciliation for ${month}. Please confirm the figures or send the corrections within the period stated.`,
    },
    {
      subject: `Business permit inspection schedule: ${month}`,
      dept: 'OPS', priority: 'Normal', confidentiality: 'Internal', dueInDays: 0,
      person: 'Dawit Mekonnen', org: 'Example City Municipality', location: 'Example City, Exampleland', email: 'inspections@municipality.example.test',
      body: `The inspection of business premises for ${month} will take place on the dates in the attached schedule. No reply is needed unless a date cannot be kept.`,
    },
  ];
}
