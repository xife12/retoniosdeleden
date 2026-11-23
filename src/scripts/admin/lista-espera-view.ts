import { supabase } from '../../lib/supabase';
import { confirmDialog } from './dialog';
import { humanError, isSessionCancelled } from './errors';
import type { Route } from './router';
import { toast } from './toast';
import '../../styles/admin/list.css';
import '../../styles/admin/lista-espera.css';

/**
 * "Lista de espera": die Anmeldungen für das Buch.
 *
 * Gegenstück zu public.lista_espera (supabase/migrations/009_lista_espera.sql).
 * Die Ansicht ist bewusst schlicht: Liste, Suche, Filter, Status wechseln,
 * endgültig löschen, CSV und Mailadressen kopieren. Namen und Adressen
 * werden nie nachträglich geändert (Nachweis der Einwilligung, Ley 18.331).
 *
 * Gelöscht wird über borrar_lista_espera(): echtes Löschen, kein
 * Papierkorb (habeas data, Art. 15).
 */

interface Fila {
  id: string;
  creado_en: string;
  nombre: string;
  mail: string;
  idioma: 'es' | 'en';
  origen: 'banner' | 'popup';
  estado: 'pendiente' | 'avisado';
}

type Filtro = 'todos' | 'pendiente' | 'avisado';

let teardown: (() => void) | null = null;

export function unmount(): void {
  teardown?.();
  teardown = null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const fechaFmt = new Intl.DateTimeFormat('es-UY', { dateStyle: 'medium', timeStyle: 'short' });

/** Zellen, die mit = + - @ beginnen, würde Excel als Formel ausführen. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function descargarCsv(filas: Fila[]): void {
  const cab = ['nombre', 'mail', 'idioma', 'origen', 'estado', 'creado_en'];
  const lineas = [cab.join(',')].concat(
    filas.map((f) =>
      [f.nombre, f.mail, f.idioma, f.origen, f.estado, f.creado_en].map(csvCell).join(','),
    ),
  );
  // BOM, damit Excel Akzente richtig liest.
  const blob = new Blob(['﻿' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url;
  a.download = `lista-de-espera-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function mount(container: HTMLElement, _route: Route): Promise<void> {
  const root = el('section', 'adm-list adm-espera');
  let filas: Fila[] = [];
  let filtro: Filtro = 'pendiente';
  let query = '';

  const head = el('div', 'adm-list__head');
  head.append(el('h1', 'adm-list__title', 'Lista de espera'));

  const acciones = el('div', 'adm-espera__acciones');
  const btnCopiar = el('button', 'btn btn--ghost btn--sm', 'Copiar correos');
  btnCopiar.type = 'button';
  const btnCsv = el('button', 'btn btn--sm', 'Descargar CSV');
  btnCsv.type = 'button';
  acciones.append(btnCopiar, btnCsv);
  head.append(acciones);
  root.append(head);

  const resumen = el('p', 'adm-espera__resumen');
  root.append(resumen);

  const tools = el('div', 'adm-list__tools');
  const chips = el('div', 'adm-list__filters');
  const defs: Array<[Filtro, string]> = [
    ['pendiente', 'Pendientes'],
    ['avisado', 'Avisados'],
    ['todos', 'Todos'],
  ];
  const chipBtns = defs.map(([valor, texto]) => {
    const b = el('button', 'adm-list__filter', texto);
    b.type = 'button';
    b.addEventListener('click', () => {
      filtro = valor;
      pintarChips();
      pintar();
    });
    chips.append(b);
    return { valor, b };
  });
  const search = el('input', 'adm-list__search');
  search.type = 'search';
  search.placeholder = 'Buscar nombre o correo…';
  search.setAttribute('aria-label', 'Buscar nombre o correo');
  search.addEventListener('input', () => {
    query = search.value.trim().toLowerCase();
    pintar();
  });
  tools.append(chips, search);
  root.append(tools);

  const lista = el('ul', 'adm-list__items');
  const vacio = el('p', 'adm-list__empty');
  root.append(lista, vacio);
  container.append(root);

  function pintarChips(): void {
    for (const { valor, b } of chipBtns) {
      b.classList.toggle('is-on', valor === filtro);
      b.setAttribute('aria-pressed', String(valor === filtro));
    }
  }

  function visibles(): Fila[] {
    return filas.filter((f) => {
      if (filtro !== 'todos' && f.estado !== filtro) return false;
      if (!query) return true;
      return f.nombre.toLowerCase().includes(query) || f.mail.toLowerCase().includes(query);
    });
  }

  async function guard(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      if (!isSessionCancelled(err)) toast(humanError(err).message, { tone: 'error' });
      await recargar();
    }
  }

  function tarjeta(f: Fila): HTMLElement {
    const li = el('li', 'adm-card adm-espera__fila');

    const info = el('div', 'adm-espera__info');
    const nombre = el('strong', 'adm-espera__nombre', f.nombre);
    const mail = el('a', 'adm-espera__mail', f.mail);
    mail.href = `mailto:${f.mail}`;
    const meta = el(
      'span',
      'adm-espera__meta',
      `${fechaFmt.format(new Date(f.creado_en))} · ${f.idioma.toUpperCase()} · ${f.origen}`,
    );
    info.append(nombre, mail, meta);

    const estado = el(
      'span',
      `adm-badge ${f.estado === 'avisado' ? 'adm-badge--published' : 'adm-badge--draft'}`,
      f.estado === 'avisado' ? 'Avisado' : 'Pendiente',
    );

    const btnEstado = el(
      'button',
      'btn btn--ghost btn--sm',
      f.estado === 'avisado' ? 'Marcar pendiente' : 'Marcar avisado',
    );
    btnEstado.type = 'button';
    btnEstado.addEventListener('click', () =>
      guard(async () => {
        const nuevo = f.estado === 'avisado' ? 'pendiente' : 'avisado';
        const { error } = await supabase.from('lista_espera').update({ estado: nuevo }).eq('id', f.id);
        if (error) throw error;
        f.estado = nuevo;
        pintar();
      }),
    );

    const btnBorrar = el('button', 'btn btn--ghost btn--sm', 'Eliminar');
    btnBorrar.type = 'button';
    btnBorrar.addEventListener('click', () =>
      guard(async () => {
        const ok = await confirmDialog({
          title: `¿Eliminar a ${f.nombre}?`,
          body: 'Se borra de verdad, sin papelera. No se puede deshacer.',
          confirmLabel: 'Eliminar',
          cancelLabel: 'Cancelar',
          tone: 'danger',
        });
        if (!ok) return;
        const { error } = await supabase.rpc('borrar_lista_espera', { p_id: f.id });
        if (error) throw error;
        filas = filas.filter((x) => x.id !== f.id);
        pintar();
        toast('Eliminado.', { tone: 'ok' });
      }),
    );

    const botones = el('div', 'adm-espera__botones');
    botones.append(btnEstado, btnBorrar);
    li.append(info, estado, botones);
    return li;
  }

  function pintar(): void {
    const pend = filas.filter((f) => f.estado === 'pendiente').length;
    resumen.textContent = `${filas.length} en total · ${pend} pendientes de aviso`;

    const v = visibles();
    lista.replaceChildren(...v.map(tarjeta));
    lista.hidden = v.length === 0;
    vacio.hidden = v.length > 0;
    vacio.textContent =
      filas.length === 0
        ? 'Todavía no se anotó nadie.'
        : 'No hay nadie que coincida con este filtro.';
    btnCsv.disabled = v.length === 0;
    btnCopiar.disabled = v.length === 0;
  }

  async function recargar(): Promise<void> {
    const { data, error } = await supabase
      .from('lista_espera')
      .select('id, creado_en, nombre, mail, idioma, origen, estado')
      .order('creado_en', { ascending: false });
    if (error) {
      toast(humanError(error).message, { tone: 'error' });
      return;
    }
    filas = (data ?? []) as Fila[];
    pintar();
  }

  btnCsv.addEventListener('click', () => descargarCsv(visibles()));
  btnCopiar.addEventListener('click', () => {
    const v = visibles();
    navigator.clipboard
      .writeText(v.map((f) => f.mail).join(', '))
      .then(() => toast(`${v.length} correos copiados.`, { tone: 'ok' }))
      .catch(() => toast('No se pudo copiar. Usá la descarga CSV.', { tone: 'error' }));
  });

  pintarChips();
  teardown = () => root.remove();
  await recargar();
}
