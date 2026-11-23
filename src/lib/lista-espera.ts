/**
 * Warteliste für das Buch — Client-Seite von supabase/migrations/009_lista_espera.sql.
 *
 * Dieselben Regeln wie in solicitudes.ts:
 *  - Der Supabase-Client wird erst beim Absenden geladen, damit die Seite
 *    auch ohne Zugangsdaten baut und läuft.
 *  - Kein `.select()`: `anon` darf nur einfügen, nicht lesen.
 *  - Die Funktion wirft nie; das Formular bleibt bei Fehlern ausgefüllt.
 */

export type ListaOrigen = 'banner' | 'popup';

export interface ListaEntrada {
  nombre: string;
  mail: string;
  idioma: 'es' | 'en';
  origen: ListaOrigen;
  consentimiento: boolean;
  /** Wortlaut neben dem Häkchen, so wie angezeigt (Nachweis, Art. 9). */
  consentimientoTexto: string;
}

export type ListaMotivo = 'sin-consentimiento' | 'sin-conexion' | 'rechazado';

export interface ListaResultado {
  ok: boolean;
  motivo?: ListaMotivo;
  detalle?: string;
}

/** Postgres-Fehlercode für einen Verstoss gegen den Unique-Index. */
const UNIQUE_VIOLATION = '23505';

export async function anotarEnLista(datos: ListaEntrada): Promise<ListaResultado> {
  const texto = datos.consentimientoTexto.trim();
  if (!datos.consentimiento || texto === '') {
    return { ok: false, motivo: 'sin-consentimiento' };
  }

  let supabase: typeof import('./supabase')['supabase'];
  try {
    ({ supabase } = await import('./supabase'));
  } catch (err) {
    return {
      ok: false,
      motivo: 'sin-conexion',
      detalle: err instanceof Error ? err.message : String(err),
    };
  }

  try {
    const { error } = await supabase.from('lista_espera').insert({
      nombre: datos.nombre.trim(),
      mail: datos.mail.trim(),
      idioma: datos.idioma,
      origen: datos.origen,
      consentimiento: true,
      consentimiento_texto: texto,
      // creado_en, consentimiento_en, estado: Trigger lista_espera_sellar().
    });

    // Schon eingetragen? Für die Person ist das ein Erfolg — und das Formular
    // verrät so nicht, wessen Adresse bereits auf der Liste steht.
    if (error && error.code !== UNIQUE_VIOLATION) {
      return { ok: false, motivo: 'rechazado', detalle: error.message };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      motivo: 'sin-conexion',
      detalle: err instanceof Error ? err.message : String(err),
    };
  }
}
