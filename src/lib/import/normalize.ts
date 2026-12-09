/**
 * Spreadsheet-cell normalisation for the bulk student import. Kept free of
 * imports so it runs in the browser, on the server and under node --test.
 */

/** "ID / Student Number", "Student_No.", "id number" -> "idstudentnumber", "studentno", "idnumber" */
export const normalizeHeader = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Excel/Word often turn "-" into en/em dashes and pad cells with invisible characters. */
export const normalizeId = (value: string) =>
  value
    .replace(/[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g, '-')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim();

/** Excel stores 09171234567 as the number 9171234567; put the leading zero back. */
export const normalizePhone = (value: string) => {
  const compact = value.replace(/[\s()-]/g, '');
  if (/^9\d{9}$/.test(compact)) return `0${compact}`;
  if (/^639\d{9}$/.test(compact)) return `0${compact.slice(2)}`;
  return compact;
};
