/**
 * Legge tutte le righe di una query superando il limite di 1000 righe per
 * richiesta del database. La query deve avere un ordine stabile (es. per id).
 */
const PAGE = 1000;
const MAX_PAGES = 200;

type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export async function fetchAllRows<T>(
  page: (from: number, to: number) => PageResult<T>,
): Promise<{ data: T[] | null; error: { message: string } | null }> {
  const all: T[] = [];
  for (let index = 0; index < MAX_PAGES; index += 1) {
    const from = index * PAGE;
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { data: null, error };
    if (data) all.push(...data);
    if (!data || data.length < PAGE) return { data: all, error: null };
  }
  return { data: null, error: { message: "Troppe righe da leggere per questo report." } };
}
