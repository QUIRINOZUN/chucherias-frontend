// =============================================================================
// inventario/inventario.ts — INVENTARIO DE INSUMOS
// =============================================================================
// Pantalla "Inventario". Solo administrador y encargado (rolGuard en
// app.routes.ts, y el servidor lo vuelve a exigir en routes/insumos.js).
//
// QUÉ HACE
//   - Lista los insumos con su existencia calculada por el servidor (suma de
//     movimientos_inventario: entrada + ajuste − salida − merma) y resalta
//     los que están en o por debajo de su cantidad_minima.
//   - La lista va agrupada por categoría de insumo (proteínas, lácteos,
//     salsas, etc. — catálogo de `categorias_insumo`, separado del de
//     categorías del MENÚ): 138 insumos en una sola lista plana era difícil
//     de navegar. Cada sección se puede colapsar; chips arriba de la lista
//     filtran por categoría (mutuamente excluyente con la búsqueda de texto,
//     igual que en el POS: buscar limpia el filtro de categoría en la
//     práctica, y elegir un chip limpia la búsqueda).
//   - Layout en dos columnas a partir de 860px (inventario.css): controles
//     (alta, buscador, chips) a la izquierda y fijos al hacer scroll; lista
//     a la derecha. En móvil se apilan en el mismo orden.
//   - Un formulario (ventana emergente) sirve para CREAR y EDITAR insumos,
//     igual que el patrón de usuarios/usuarios.ts (modoFormulario decide el
//     endpoint). Incluye alta rápida de proveedor Y de categoría sin salir
//     del formulario (2026-10-08).
//   - Filtro de proveedor en chips (2026-10-08), eje independiente igual que
//     el de nivel de stock: se combina con búsqueda/categoría/nivel en vez
//     de limpiarlos.
//   - Cada tarjeta muestra un indicador de color de su nivel de stock
//     (bajo/medio/alto) junto a la existencia — mismos colores que sus
//     chips de filtro, para reconocerlo de un vistazo sin leer el número.
//   - Otra ventana emergente registra un movimiento manual: "Entrada"
//     (mercancía recibida) o "Ajuste" (corrección de conteo, con motivo
//     obligatorio). La "salida" es automática: la genera routes/ordenes.js al
//     avanzar una comanda a 'preparando' (descuento por receta) — no se
//     registra a mano.
//   - Cada fila se puede expandir para ver su historial de movimientos.
//   - La ventana de movimiento permite capturar la cantidad en una unidad
//     "de compra" (kg/L) distinta a la unidad "de consumo" del insumo
//     (g/ml, la que usa la receta): se convierte antes de enviarla al
//     servidor (ver opcionesSurtido) — la unidad de consumo NUNCA cambia.
//   - Gramaje (2026-10-22): en cada tarjeta, tocar la unidad de la
//     existencia (g/kg/ml/L) la cambia a su par natural — SOLO para
//     mostrarla, nunca toca `existencia`/`cantidad_minima`/`unidad_medida`
//     reales, ni manda nada al servidor. Mismo patrón de `Set<id>` que ya
//     usa `categoriasColapsadas` para un toggle por fila.
// =============================================================================
import { Component, HostListener, OnInit, computed, signal } from '@angular/core';
import { CurrencyPipe, DatePipe, DecimalPipe } from '@angular/common';
import { AuthService } from '../core/auth';
import { FocoDialogoDirective } from '../core/foco-dialogo';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { ThemeService } from '../core/theme';
import {
  CategoriaInsumo,
  CompraInsumo,
  DatosInsumo,
  Insumo,
  InsumosService,
  MovimientoInventario,
  ResultadoConteo,
} from '../core/insumos';
import { Proveedor, ProveedoresService } from '../core/proveedores';
import { ComprasService, PrecioProveedor, SugerenciaCompra } from '../core/compras';
import { NegocioService } from '../core/negocio';
import { centrar, dinero, LINEA_DOBLE, LINEA_SIMPLE, sinAcentos } from '../core/ticket-formato';

type ModoFormularioInsumo = 'crear' | 'editar' | null;
type TipoMovimiento = 'entrada' | 'ajuste' | 'merma' | null;
// 'negativo' (2026-11-01) es un caso aparte de 'bajo': una existencia
// negativa no es "poco stock", es un dato IMPOSIBLE (algo se descontó más
// de lo que había) — antes ambos casos se veían exactamente igual (mismo
// punto rojo, mismo chip "Bajo"), así que nada distinguía una alerta
// normal de reabastecimiento de un error real que conviene investigar
// (ej. una venta/merma duplicada, una conversión de unidad mal hecha).
type NivelStock = 'negativo' | 'bajo' | 'medio' | 'alto';

// "Comprar" (2026-12-29, antes el módulo aparte "Compras"): insumos bajo su
// mínimo agrupados por proveedor, para pedirlos o imprimir la lista.
interface GrupoComprar {
  proveedorId: number | null;
  proveedor: string;
  items: SugerenciaCompra[];
}

// Clave de agrupación para insumos sin categoria_id (NULL en la base): un id
// real nunca es negativo, así que -1 no puede chocar con ninguna categoría.
const SIN_CATEGORIA_ID = -1;
// Mismo truco para el filtro de proveedor: -1 representa "sin proveedor".
const SIN_PROVEEDOR_ID = -1;

// Clasifica la existencia de un insumo relativa a su propio mínimo (no hay
// un "máximo" capturado en ningún lado, así que se usa el mínimo como única
// referencia): bajo = ya en alerta (existencia <= mínimo, igual que
// `insumo.alerta`); alto = el doble del mínimo o más; medio = lo que queda
// en medio. Si el mínimo todavía está en 0 (la mayoría de los 138 insumos
// reales — ver nota en CLAUDE.md), "medio" queda vacío a propósito (0 <
// existencia <= 0 nunca se cumple): sin un mínimo real capturado no hay con
// qué distinguir "medio" de "alto", así que todo lo que no sea bajo cae en
// alto.
function nivelStock(insumo: Insumo): NivelStock {
  if (insumo.existencia < 0) {
    return 'negativo';
  }
  // Sin mínimo capturado no hay nivel que comparar (igual que insumo.alerta).
  if (insumo.cantidad_minima <= 0) {
    return 'alto';
  }
  if (insumo.existencia <= insumo.cantidad_minima) {
    return 'bajo';
  }
  if (insumo.existencia <= insumo.cantidad_minima * 2) {
    return 'medio';
  }
  return 'alto';
}

// Una sección de la lista: todos los insumos de una misma categoría.
interface GrupoInsumos {
  id: number;
  nombre: string;
  insumos: Insumo[];
}

// Una unidad en la que se puede CAPTURAR un movimiento (entrada/ajuste),
// distinta de la unidad de CONSUMO del insumo (la de la receta, que nunca
// cambia). `factor` convierte de esta unidad a la unidad base del insumo:
// cantidad_base = cantidad_capturada * factor.
interface OpcionUnidadSurtido {
  valor: string;
  etiqueta: string;
  factor: number;
}

// No compramos cebolla en gramos, sino en kilos: para insumos en gramos o
// mililitros se ofrece también su unidad "grande" (kg/L) para capturar el
// movimiento; se convierte a la unidad base (g/ml, la que usa la receta)
// antes de mandarla al servidor. El resto de unidades no tiene una
// conversión natural, así que solo se ofrecen a sí mismas.
function opcionesSurtido(unidadBase: string): OpcionUnidadSurtido[] {
  if (unidadBase === 'g') {
    return [
      { valor: 'g', etiqueta: 'g', factor: 1 },
      { valor: 'kg', etiqueta: 'kg', factor: 1000 },
    ];
  }
  if (unidadBase === 'ml') {
    return [
      { valor: 'ml', etiqueta: 'ml', factor: 1 },
      { valor: 'l', etiqueta: 'L', factor: 1000 },
    ];
  }
  return [{ valor: unidadBase, etiqueta: unidadBase, factor: 1 }];
}

// Gramaje (2026-10-22): el par "natural" de cada unidad, para MOSTRAR la
// existencia/mínimo ya capturados en la otra unidad, sin tocar el valor
// guardado (`unidad_medida` del insumo nunca cambia). `u`/`porción` no
// tienen un par natural — no se les ofrece el toggle.
const UNIDAD_ALTERNA: Record<string, { unidad: string; factor: number }> = {
  g: { unidad: 'kg', factor: 1 / 1000 },
  kg: { unidad: 'g', factor: 1000 },
  ml: { unidad: 'l', factor: 1 / 1000 },
  l: { unidad: 'ml', factor: 1000 },
};

// Redondea a 3 decimales (suficiente para no arrastrar errores de punto
// flotante, ej. 2.5 kg → 2500 g → de vuelta 2.5, no 2.4999999999999996).
function redondear(valor: number): number {
  return Math.round(valor * 1000) / 1000;
}

@Component({
  selector: 'app-inventario',
  standalone: true,
  imports: [DatePipe, DecimalPipe, CurrencyPipe, FocoDialogoDirective],
  templateUrl: './inventario.html',
  styleUrl: './inventario.css',
})
export class InventarioComponent implements OnInit {
  insumos = signal<Insumo[]>([]);
  proveedores = signal<Proveedor[]>([]);
  categorias = signal<CategoriaInsumo[]>([]);
  cargando = signal(true);
  error = signal('');
  busqueda = signal('');

  // Categoría elegida en los chips de arriba de la lista (null = "Todas").
  // Igual que en el POS, buscar por texto y filtrar por categoría son
  // mutuamente excluyentes: mientras hay texto, la búsqueda ignora el chip
  // activo y mira todo el catálogo; elegir un chip limpia la búsqueda.
  categoriaFiltroId = signal<number | null>(null);

  // Nivel de stock elegido en sus propios chips ("Todos" / Bajo / Medio /
  // Alto — ver nivelStock arriba). A diferencia de la categoría, este filtro
  // es un eje INDEPENDIENTE: se combina con la búsqueda o la categoría activa
  // en vez de limpiarlas, porque responde una pregunta distinta ("¿cuáles
  // están bajos?") que tiene sentido dentro de cualquier categoría o búsqueda.
  nivelStockFiltro = signal<NivelStock | null>(null);

  // Proveedor elegido en sus propios chips (2026-10-08) — igual que el nivel
  // de stock, es un eje INDEPENDIENTE: se combina con la búsqueda, la
  // categoría o el nivel en vez de limpiarlos ("¿qué tengo de este
  // proveedor en la categoría X?" es una pregunta válida). SIN_PROVEEDOR_ID
  // filtra los insumos sin proveedor asignado.
  proveedorFiltroId = signal<number | null>(null);

  // Categorías colapsadas (por id; SIN_CATEGORIA_ID para el grupo "Sin
  // categoría"). Ninguna colapsada por default: todo visible al entrar.
  categoriasColapsadas = signal<Set<number>>(new Set());

  // Insumos visibles según la búsqueda/categoría; los que tienen alerta van
  // primero dentro de cada grupo para que salten a la vista sin buscarlos.
  insumosVisibles = computed(() => {
    const texto = this.busqueda().trim().toLowerCase();
    let lista = this.insumos();
    if (texto) {
      lista = lista.filter((i) => i.nombre.toLowerCase().includes(texto));
    } else if (this.categoriaFiltroId() != null) {
      lista = lista.filter(
        (i) => (i.categoria_id ?? SIN_CATEGORIA_ID) === this.categoriaFiltroId(),
      );
    }
    const nivel = this.nivelStockFiltro();
    if (nivel) {
      lista = lista.filter((i) => nivelStock(i) === nivel);
    }
    const proveedorId = this.proveedorFiltroId();
    if (proveedorId != null) {
      lista = lista.filter((i) => (i.proveedor_id ?? SIN_PROVEEDOR_ID) === proveedorId);
    }
    return [...lista].sort((a, b) => Number(b.alerta) - Number(a.alerta));
  });

  // Nivel de stock de un insumo, expuesto para la plantilla (el indicador de
  // color en cada tarjeta) — reutiliza la misma clasificación que ya usan
  // los chips de nivel, así el color de la tarjeta siempre coincide con el
  // chip que la filtraría.
  nivelDe(insumo: Insumo): NivelStock {
    return nivelStock(insumo);
  }

  // La lista, ya agrupada por categoría en el mismo orden en que existen las
  // categorías (de cocina a mostrador); "Sin categoría" queda al final.
  gruposVisibles = computed<GrupoInsumos[]>(() => {
    const porCategoria = new Map<number, Insumo[]>();
    for (const insumo of this.insumosVisibles()) {
      const clave = insumo.categoria_id ?? SIN_CATEGORIA_ID;
      if (!porCategoria.has(clave)) {
        porCategoria.set(clave, []);
      }
      porCategoria.get(clave)!.push(insumo);
    }

    const grupos: GrupoInsumos[] = this.categorias()
      .filter((c) => porCategoria.has(c.id))
      .map((c) => ({ id: c.id, nombre: c.nombre, insumos: porCategoria.get(c.id)! }));

    if (porCategoria.has(SIN_CATEGORIA_ID)) {
      grupos.push({
        id: SIN_CATEGORIA_ID,
        nombre: 'Sin categoría',
        insumos: porCategoria.get(SIN_CATEGORIA_ID)!,
      });
    }
    return grupos;
  });

  cantidadAlertas = computed(() => this.insumos().filter((i) => i.alerta).length);

  // Cuántos insumos tiene cada categoría en total (sin filtrar), para el
  // número junto a cada chip.
  private conteoPorCategoria = computed(() => {
    const mapa = new Map<number, number>();
    for (const insumo of this.insumos()) {
      const clave = insumo.categoria_id ?? SIN_CATEGORIA_ID;
      mapa.set(clave, (mapa.get(clave) ?? 0) + 1);
    }
    return mapa;
  });

  contarCategoria(id: number | null): number {
    return id === null ? this.insumos().length : (this.conteoPorCategoria().get(id) ?? 0);
  }

  seleccionarCategoria(id: number | null): void {
    this.categoriaFiltroId.set(id);
    this.busqueda.set('');
  }

  // Cuántos insumos hay en cada nivel de stock, SIN aplicar el resto de los
  // filtros (mismo criterio que contarCategoria: el número junto al chip
  // siempre refleja el total real, no lo que ya está filtrado).
  private conteoPorNivel = computed(() => {
    const mapa = new Map<NivelStock, number>();
    for (const insumo of this.insumos()) {
      const nivel = nivelStock(insumo);
      mapa.set(nivel, (mapa.get(nivel) ?? 0) + 1);
    }
    return mapa;
  });

  contarNivel(nivel: NivelStock | null): number {
    return nivel === null ? this.insumos().length : (this.conteoPorNivel().get(nivel) ?? 0);
  }

  // A diferencia de seleccionarCategoria, elegir el mismo nivel otra vez lo
  // apaga (toggle): es un filtro secundario, no hay un estado "sin elegir"
  // separado del "Todos" explícito en los chips.
  seleccionarNivel(nivel: NivelStock | null): void {
    this.nivelStockFiltro.set(this.nivelStockFiltro() === nivel ? null : nivel);
  }

  // Cuántos insumos tiene cada proveedor en total (sin filtrar), mismo
  // criterio que conteoPorCategoria/conteoPorNivel.
  private conteoPorProveedor = computed(() => {
    const mapa = new Map<number, number>();
    for (const insumo of this.insumos()) {
      const clave = insumo.proveedor_id ?? SIN_PROVEEDOR_ID;
      mapa.set(clave, (mapa.get(clave) ?? 0) + 1);
    }
    return mapa;
  });

  contarProveedor(id: number | null): number {
    return id === null ? this.insumos().length : (this.conteoPorProveedor().get(id) ?? 0);
  }

  // Eje independiente, igual que seleccionarNivel: elegir el mismo
  // proveedor otra vez lo apaga.
  seleccionarProveedor(id: number | null): void {
    this.proveedorFiltroId.set(this.proveedorFiltroId() === id ? null : id);
  }

  estaColapsada(id: number): boolean {
    return this.categoriasColapsadas().has(id);
  }

  // ---- Gramaje (2026-10-22, ver cabecera del archivo) -----------------------
  // Ids de insumo que se están mostrando en su unidad ALTERNA (g⇄kg, ml⇄L)
  // — puramente de pantalla, nunca toca `existencia`/`cantidad_minima`/
  // `unidad_medida` reales ni manda nada al servidor.
  unidadAlternaActiva = signal<Set<number>>(new Set());

  tieneUnidadAlterna(insumo: Insumo): boolean {
    return insumo.unidad_medida in UNIDAD_ALTERNA;
  }

  alternarUnidadMostrada(id: number): void {
    this.unidadAlternaActiva.update((set) => {
      const nuevo = new Set(set);
      if (nuevo.has(id)) {
        nuevo.delete(id);
      } else {
        nuevo.add(id);
      }
      return nuevo;
    });
  }

  // La unidad que se pinta en la tarjeta: la real, o su par alterno si se
  // activó el toggle de esa fila.
  unidadMostrada(insumo: Insumo): string {
    if (!this.unidadAlternaActiva().has(insumo.id)) {
      return insumo.unidad_medida;
    }
    return UNIDAD_ALTERNA[insumo.unidad_medida]?.unidad ?? insumo.unidad_medida;
  }

  // La unidad a la que se pasaría al volver a tocar el botón — para el
  // aria-label ("Ver en gramos" cuando ahora mismo se muestra en kg, etc.).
  unidadSiguiente(insumo: Insumo): string {
    return UNIDAD_ALTERNA[this.unidadMostrada(insumo)]?.unidad ?? insumo.unidad_medida;
  }

  // Convierte un valor (existencia o mínimo) a la unidad que se está
  // mostrando — las dos cifras de la misma tarjeta siempre viajan juntas,
  // para no mezclar "existencia en g" con "mínimo en kg".
  valorMostrado(insumo: Insumo, valor: number): number {
    if (!this.unidadAlternaActiva().has(insumo.id)) {
      return valor;
    }
    const alterna = UNIDAD_ALTERNA[insumo.unidad_medida];
    return alterna ? redondear(valor * alterna.factor) : valor;
  }

  alternarColapso(id: number): void {
    this.categoriasColapsadas.update((set) => {
      const nuevo = new Set(set);
      if (nuevo.has(id)) {
        nuevo.delete(id);
      } else {
        nuevo.add(id);
      }
      return nuevo;
    });
  }

  // ---- Formulario de alta/edición de insumo ----
  modoFormulario = signal<ModoFormularioInsumo>(null);
  insumoEditandoId = signal<number | null>(null);
  nombreForm = signal('');
  unidadForm = signal('g');
  minimoForm = signal(0);
  proveedorIdForm = signal<number | null>(null);
  categoriaIdForm = signal<number | null>(null);
  // RF-16 (2026-10-13): cargo extra cuando este insumo se elige como opción
  // con costo en el POS (ej. "cacahuate diferente" +$5) — null = sin cargo.
  costoExtraForm = signal<number | null>(null);
  // Costeo y rentabilidad (2026-10-27): costo de una unidad de este insumo
  // — null = todavía sin capturar.
  costoUnitarioForm = signal<number | null>(null);
  procesandoForm = signal(false);
  errorFormulario = signal('');

  // Aviso de cambio de unidad arriesgado (2026-11-01): la unidad de un
  // insumo con movimientos/recetas ya guardados NUNCA debería cambiar sin
  // que quien edita sepa el riesgo — ver cambioRiesgosoDeUnidad() abajo.
  // Se guardan al abrir "editar" para comparar contra lo que se vaya
  // tecleando en unidadForm. unidadOriginalAlEditar se lee también desde
  // la plantilla (texto del aviso), por eso no es privada.
  unidadOriginalAlEditar = signal<string | null>(null);
  private enUsoAlEditar = signal(false);

  // Alta rápida de proveedor dentro del mismo formulario.
  mostrarNuevoProveedor = signal(false);
  nombreProveedorForm = signal('');
  procesandoProveedor = signal(false);

  // Alta rápida de categoría dentro del mismo formulario (2026-10-08) —
  // mismo patrón que el proveedor de arriba.
  mostrarNuevaCategoria = signal(false);
  nombreCategoriaForm = signal('');
  procesandoCategoria = signal(false);

  // ---- Ventana de movimiento (entrada / ajuste) ----
  tipoMovimiento = signal<TipoMovimiento>(null);
  insumoMovimiento = signal<Insumo | null>(null);
  cantidadMovimientoForm = signal<number | null>(null);
  // Unidad en la que se está CAPTURANDO el movimiento (puede ser distinta a
  // la unidad base del insumo — ver opcionesSurtido arriba).
  unidadMovimientoForm = signal('g');
  motivoMovimientoForm = signal('');
  procesandoMovimiento = signal(false);
  errorMovimiento = signal('');

  // Costo TOTAL de ESTA compra (2026-10-31, solo aplica cuando
  // tipoMovimiento es 'entrada') — opcional; lo que de verdad se pagó por
  // toda la cantidad capturada arriba (ej. "pagué $140 por estos 2 kg"),
  // NUNCA el costo de una sola unidad base — ese lo calcula guardarMovimiento()
  // dividiendo entre la cantidad ya convertida a base (cantidadBase), mismo
  // criterio que ya aplica la propia cantidad del movimiento. Guardarlo así
  // actualiza insumos.costo_unitario y queda en el historial de compras (ver
  // compraHistorialInsumo abajo).
  //
  // CORRECCIÓN (2026-11-01): antes este campo se mandaba tal cual al
  // servidor como "costo por unidad base", sin convertir — con una entrada
  // capturada en kg, alguien que escribiera el costo TOTAL de su compra
  // (lo natural: "esto pagué") terminaba guardando ese monto como costo
  // POR GRAMO, 1000x más alto del real. Era un bug real, no solo una
  // etiqueta confusa: corrompía en silencio el margen de Recetario y
  // Reportes → Rentabilidad.
  costoTotalCompraForm = signal<number | null>(null);
  compraHistorialInsumo = signal<CompraInsumo[]>([]);
  cargandoCompraHistorial = signal(false);

  // Opciones de unidad disponibles para el insumo del movimiento actual.
  opcionesUnidadMovimiento = computed<OpcionUnidadSurtido[]>(() => {
    const insumo = this.insumoMovimiento();
    return insumo ? opcionesSurtido(insumo.unidad_medida) : [];
  });

  // Costo por unidad BASE que de verdad se va a guardar — se deriva del
  // costo total capturado entre la cantidad ya convertida a base, la MISMA
  // cuenta que hace guardarMovimiento() al enviar la entrada (ver ahí el
  // porqué, 2026-11-01). Expuesto como computed para mostrarlo en vivo en
  // el formulario (vista previa, "= $0.07/g") y para no duplicar la cuenta
  // en dos lugares distintos que podrían desincronizarse.
  costoPorUnidadBasePreview = computed<number | null>(() => {
    const costoTotal = this.costoTotalCompraForm();
    const cantidad = this.cantidadMovimientoForm();
    const factor = this.opcionesUnidadMovimiento().find(
      (o) => o.valor === this.unidadMovimientoForm(),
    )?.factor;
    if (costoTotal == null || !cantidad || !factor) {
      return null;
    }
    const cantidadBase = cantidad * factor;
    if (cantidadBase <= 0) {
      return null;
    }
    // 6 decimales (insumos.costo_unitario es NUMERIC(14,6) desde
    // 2026-11-02): con solo 2, 50 kg por $60 ($0.0012/g) se guardaba como 0.
    return Math.round((costoTotal / cantidadBase) * 1e6) / 1e6;
  });

  // Cuánto equivale la cantidad capturada en la unidad base del insumo, para
  // mostrar "= 2500 g" bajo el campo cuando la unidad elegida no es la base.
  cantidadConvertida = computed(() => {
    const cantidad = this.cantidadMovimientoForm();
    const opcion = this.opcionesUnidadMovimiento().find(
      (o) => o.valor === this.unidadMovimientoForm(),
    );
    if (cantidad == null || !opcion) {
      return null;
    }
    return Math.round(cantidad * opcion.factor * 100) / 100;
  });

  // AJUSTE (2026-11-10): el usuario captura la cantidad REAL que hay ahora
  // (para corregir un conteo mal capturado) y el sistema calcula la
  // diferencia contra la existencia actual; al servidor sigue llegando solo
  // el movimiento de ajuste (positivo o negativo), nada cambia en el backend.
  ajusteDiferencia = computed<number | null>(() => {
    const insumo = this.insumoMovimiento();
    const cantidad = this.cantidadMovimientoForm();
    if (this.tipoMovimiento() !== 'ajuste' || !insumo || cantidad == null) {
      return null;
    }
    const factor =
      this.opcionesUnidadMovimiento().find((o) => o.valor === this.unidadMovimientoForm())
        ?.factor ?? 1;
    return Math.round((cantidad * factor - Number(insumo.existencia)) * 100) / 100;
  });

  mostrarConversion = computed(() => {
    const insumo = this.insumoMovimiento();
    return (
      !!insumo &&
      this.unidadMovimientoForm() !== insumo.unidad_medida &&
      this.cantidadConvertida() != null
    );
  });

  // ---- Menú "⋯" de acciones por fila (2026-11-04) ----
  // Una sola fila con el menú abierto a la vez; se cierra al tocar fuera, con
  // Escape o al elegir una acción (las ventanas que abren ya lo hacen visible).
  menuAccionesId = signal<number | null>(null);

  alternarMenuAcciones(id: number, evento: Event): void {
    // stopPropagation: si no, el clic llegaría al listener de documento de abajo
    // y cerraría el menú que se acaba de abrir.
    evento.stopPropagation();
    this.menuAccionesId.set(this.menuAccionesId() === id ? null : id);
  }

  @HostListener('document:click')
  @HostListener('document:keydown.escape')
  cerrarMenuAcciones(): void {
    if (this.menuAccionesId() !== null) {
      this.menuAccionesId.set(null);
    }
  }

  // ---- Historial expandible por fila ----
  insumoHistorialId = signal<number | null>(null);
  historialMovimientos = signal<MovimientoInventario[]>([]);
  cargandoHistorial = signal(false);

  // ---- Captura rápida de costos (2026-10-30) --------------------------------
  // Costeo y Rentabilidad (2026-10-27) solo dan números reales si cada insumo
  // tiene costo_unitario capturado — hasta ahora, la única forma de
  // capturarlo era abrir el formulario completo de edición de CADA insumo
  // (nombre, unidad, mínimo, proveedor...) uno por uno. Esta ventana es una
  // tabla angosta, solo para esto: nombre + unidad + un campo de costo que
  // se guarda SOLO con esa columna (PATCH parcial) en cuanto se sale del
  // campo, sin tener que abrir/cerrar el formulario completo 149 veces.
  mostrarCapturaCostos = signal(false);
  busquedaCostos = signal('');
  guardandoCostoId = signal<number | null>(null);
  erroresCosto = signal<Map<number, string>>(new Map());

  insumosParaCostos = computed(() => {
    const texto = this.busquedaCostos().trim().toLowerCase();
    const lista = texto
      ? this.insumos().filter((i) => i.nombre.toLowerCase().includes(texto))
      : this.insumos();
    return [...lista].sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

  // Cuántos insumos YA tienen costo capturado, del total real (no del
  // filtro de búsqueda) — para ver el avance sin tener que contarlos.
  totalConCosto = computed(() => this.insumos().filter((i) => i.costo_unitario != null).length);
  totalInsumosReal = computed(() => this.insumos().length);

  // ---- Conteo físico (2026-11-16) ---------------------------------------------
  // Se cuenta lo que hay en la bodega y se compara contra la existencia que
  // calculó el sistema; las diferencias se aplican como ajustes (un solo paso,
  // todo o nada). Primero se REVISA (simulación sin escribir) y solo entonces
  // se aplica.
  mostrarConteo = signal(false);
  busquedaConteo = signal('');
  notaConteo = signal('');
  conteoCaptura = signal<Map<number, string>>(new Map());
  revisionConteo = signal<ResultadoConteo | null>(null);
  trabajandoConteo = signal(false);
  errorConteo = signal('');
  conteoAplicado = signal<ResultadoConteo | null>(null);

  insumosParaConteo = computed(() => {
    const texto = this.busquedaConteo().trim().toLowerCase();
    const lista = texto
      ? this.insumos().filter((i) => i.nombre.toLowerCase().includes(texto))
      : this.insumos();
    return [...lista].sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

  // Cuántos insumos ya tienen una cantidad capturada en este conteo.
  totalContados = computed(() => this.conteoCaptura().size);

  abrirConteo(): void {
    this.conteoCaptura.set(new Map());
    this.busquedaConteo.set('');
    this.notaConteo.set('');
    this.revisionConteo.set(null);
    this.conteoAplicado.set(null);
    this.errorConteo.set('');
    this.mostrarConteo.set(true);
  }

  cerrarConteo(): void {
    if (this.trabajandoConteo()) return;
    this.mostrarConteo.set(false);
  }

  // Guarda lo escrito en la captura (vacío = no contado).
  capturarConteo(insumoId: number, texto: string): void {
    const valor = texto.trim();
    this.conteoCaptura.update((mapa) => {
      const nuevo = new Map(mapa);
      if (valor === '') nuevo.delete(insumoId);
      else nuevo.set(insumoId, valor);
      return nuevo;
    });
    this.revisionConteo.set(null);
  }

  // Diferencia en vivo (contado − sistema) de un insumo, o null si no hay captura válida.
  diferenciaConteo(insumo: Insumo): number | null {
    const texto = this.conteoCaptura().get(insumo.id);
    if (texto === undefined) return null;
    const contada = Number(texto);
    if (!Number.isFinite(contada) || contada < 0) return null;
    return Math.round((contada - Number(insumo.existencia)) * 100) / 100;
  }

  private conteosParaEnviar(): { insumo_id: number; cantidad_contada: number }[] | null {
    const lista: { insumo_id: number; cantidad_contada: number }[] = [];
    for (const [id, texto] of this.conteoCaptura()) {
      const n = Number(texto);
      if (!Number.isFinite(n) || n < 0) {
        this.errorConteo.set('Hay una cantidad inválida: debe ser un número de cero o más.');
        return null;
      }
      lista.push({ insumo_id: id, cantidad_contada: n });
    }
    return lista;
  }

  revisarConteo(): void {
    const conteos = this.conteosParaEnviar();
    if (!conteos || conteos.length === 0) return;
    this.errorConteo.set('');
    this.trabajandoConteo.set(true);
    this.insumosService.contarInventario(conteos, this.notaConteo(), false).subscribe({
      next: (r) => {
        this.trabajandoConteo.set(false);
        this.revisionConteo.set(r);
      },
      error: (e: HttpErrorResponse) => {
        this.trabajandoConteo.set(false);
        this.errorConteo.set(e.error?.error || 'No se pudo revisar el conteo.');
      },
    });
  }

  aplicarConteo(): void {
    const conteos = this.conteosParaEnviar();
    if (!conteos || conteos.length === 0) return;
    this.errorConteo.set('');
    this.trabajandoConteo.set(true);
    this.insumosService.contarInventario(conteos, this.notaConteo(), true).subscribe({
      next: (r) => {
        this.trabajandoConteo.set(false);
        this.conteoAplicado.set(r);
        this.revisionConteo.set(null);
        this.cargarInsumos();
      },
      error: (e: HttpErrorResponse) => {
        this.trabajandoConteo.set(false);
        this.errorConteo.set(e.error?.error || 'No se pudo aplicar el conteo.');
      },
    });
  }

  // ---- Eliminar historial (2026-10-29): solo administrador, irreversible ----
  esAdministrador = computed(() => this.authService.usuarioActual()?.rol === 'administrador');
  // Eliminar UN insumo (2026-11-10): confirmación aparte del borrado de historial.
  insumoAEliminar = signal<Insumo | null>(null);
  eliminandoInsumo = signal(false);
  errorEliminarInsumo = signal('');
  // "Eliminar sin bloquear por historial" (2026-12-29): si el insumo ya
  // tenía registros ligados, el servidor lo desactiva en vez de borrarlo —
  // el resultado se muestra dentro de la misma ventana, sin cerrarla sola.
  resultadoEliminarInsumo = signal<string | null>(null);

  abrirEliminarInsumo(insumo: Insumo): void {
    this.errorEliminarInsumo.set('');
    this.resultadoEliminarInsumo.set(null);
    this.insumoAEliminar.set(insumo);
  }

  cerrarEliminarInsumo(): void {
    this.insumoAEliminar.set(null);
    if (this.resultadoEliminarInsumo()) {
      this.cargarInsumos();
    }
  }

  confirmarEliminarInsumo(): void {
    const insumo = this.insumoAEliminar();
    if (!insumo || this.eliminandoInsumo()) {
      return;
    }
    this.eliminandoInsumo.set(true);
    this.errorEliminarInsumo.set('');
    this.insumosService.eliminar(insumo.id).subscribe({
      next: (resultado) => {
        this.eliminandoInsumo.set(false);
        if (resultado.desactivado) {
          this.resultadoEliminarInsumo.set(
            resultado.mensaje ?? 'Ya tiene historial ligado — se desactivó en su lugar.',
          );
        } else {
          this.insumoAEliminar.set(null);
          this.cargarInsumos();
        }
      },
      error: (error: HttpErrorResponse) => {
        this.eliminandoInsumo.set(false);
        this.errorEliminarInsumo.set(error.error?.error || 'No se pudo eliminar el insumo.');
      },
    });
  }

  // Reactiva un insumo que quedó desactivado (ver DELETE de arriba).
  reactivarInsumo(insumo: Insumo): void {
    this.menuAccionesId.set(null);
    this.insumosService.activar(insumo.id, true).subscribe({
      next: () => this.cargarInsumos(),
      error: () => {
        this.error.set('No se pudo reactivar el insumo.');
      },
    });
  }

  mostrarEliminarHistorial = signal(false);
  desdeEliminarHistorial = signal('');
  hastaEliminarHistorial = signal('');
  eliminandoHistorial = signal(false);
  errorEliminarHistorial = signal('');
  resultadoEliminarHistorial = signal<string | null>(null);

  constructor(
    private insumosService: InsumosService,
    private proveedoresService: ProveedoresService,
    private comprasService: ComprasService,
    public negocioService: NegocioService,
    private authService: AuthService,
    public themeService: ThemeService,
    private router: Router,
  ) {}

  ngOnInit(): void {
    this.negocioService.cargar();
    this.cargarInsumos();
    this.cargarProveedores();
    this.cargarCategorias();
  }

  cargarInsumos(): void {
    this.cargando.set(true);
    this.insumosService.listar().subscribe({
      next: (insumos) => {
        this.insumos.set(insumos);
        this.cargando.set(false);
      },
      error: () => {
        this.error.set('No se pudieron cargar los insumos.');
        this.cargando.set(false);
      },
    });
  }

  cargarProveedores(): void {
    this.proveedoresService.listar().subscribe({
      next: (proveedores) => this.proveedores.set(proveedores),
      error: () => {
        // El formulario simplemente se queda sin opciones de proveedor; el
        // resto de la pantalla sigue funcionando.
      },
    });
  }

  cargarCategorias(): void {
    this.insumosService.listarCategorias().subscribe({
      next: (categorias) => this.categorias.set(categorias),
      error: () => {
        // Sin categorías la lista simplemente sale sin agrupar (todo cae en
        // "Sin categoría"); el resto de la pantalla sigue funcionando.
      },
    });
  }

  // ---- Alta/edición de insumo ----

  abrirCreacionInsumo(): void {
    this.modoFormulario.set('crear');
    this.insumoEditandoId.set(null);
    this.nombreForm.set('');
    this.unidadForm.set('g');
    this.minimoForm.set(0);
    this.proveedorIdForm.set(null);
    // Si se estaba viendo una categoría filtrada, se preselecciona: lo más
    // común es dar de alta un insumo mientras se navega esa misma sección.
    this.categoriaIdForm.set(this.categoriaFiltroId());
    this.costoExtraForm.set(null);
    this.costoUnitarioForm.set(null);
    this.mostrarNuevoProveedor.set(false);
    this.nombreProveedorForm.set('');
    this.mostrarNuevaCategoria.set(false);
    this.nombreCategoriaForm.set('');
    this.errorFormulario.set('');
    // Un insumo nuevo nunca está "en uso" todavía — sin riesgo de cambio de unidad.
    this.unidadOriginalAlEditar.set(null);
    this.enUsoAlEditar.set(false);
  }

  abrirEdicionInsumo(insumo: Insumo): void {
    this.modoFormulario.set('editar');
    this.insumoEditandoId.set(insumo.id);
    this.nombreForm.set(insumo.nombre);
    this.unidadForm.set(insumo.unidad_medida);
    this.minimoForm.set(insumo.cantidad_minima);
    this.proveedorIdForm.set(insumo.proveedor_id);
    this.categoriaIdForm.set(insumo.categoria_id);
    this.costoExtraForm.set(insumo.costo_extra != null ? Number(insumo.costo_extra) : null);
    this.costoUnitarioForm.set(
      insumo.costo_unitario != null ? Number(insumo.costo_unitario) : null,
    );
    this.mostrarNuevoProveedor.set(false);
    this.nombreProveedorForm.set('');
    this.mostrarNuevaCategoria.set(false);
    this.nombreCategoriaForm.set('');
    this.errorFormulario.set('');
    this.unidadOriginalAlEditar.set(insumo.unidad_medida);
    this.enUsoAlEditar.set(insumo.en_uso);
  }

  // Cambiar la unidad de un insumo que YA tiene movimientos/recetas
  // reinterpreta en silencio todo lo que ya se guardó (ver comentario de
  // NivelStock arriba) — se avisa (no se bloquea: puede ser una
  // corrección legítima de un error de captura), solo cuando de verdad
  // hay algo que se reinterpretaría.
  cambioRiesgosoDeUnidad = computed(() => {
    const original = this.unidadOriginalAlEditar();
    return (
      this.modoFormulario() === 'editar' &&
      this.enUsoAlEditar() &&
      original !== null &&
      this.unidadForm() !== original
    );
  });

  cerrarFormularioInsumo(): void {
    this.modoFormulario.set(null);
  }

  puedeGuardarInsumo(): boolean {
    if (this.procesandoForm()) {
      return false;
    }
    return (
      this.nombreForm().trim().length > 0 &&
      this.unidadForm().trim().length > 0 &&
      this.minimoForm() >= 0
    );
  }

  guardarFormularioInsumo(): void {
    if (!this.puedeGuardarInsumo()) {
      return;
    }
    this.procesandoForm.set(true);
    this.errorFormulario.set('');

    const datos: DatosInsumo = {
      nombre: this.nombreForm().trim(),
      unidad_medida: this.unidadForm(),
      cantidad_minima: this.minimoForm(),
      proveedor_id: this.proveedorIdForm(),
      categoria_id: this.categoriaIdForm(),
      costo_extra: this.costoExtraForm(),
      costo_unitario: this.costoUnitarioForm(),
    };

    const peticion =
      this.modoFormulario() === 'crear'
        ? this.insumosService.crear(datos)
        : this.insumosService.editar(this.insumoEditandoId()!, datos);

    peticion.subscribe({
      next: () => {
        this.procesandoForm.set(false);
        this.modoFormulario.set(null);
        this.cargarInsumos();
      },
      error: (error: HttpErrorResponse) => {
        this.procesandoForm.set(false);
        this.errorFormulario.set(error.error?.error || 'Ocurrió un error al guardar el insumo.');
      },
    });
  }

  // Alta rápida de proveedor sin salir del formulario de insumo: lo agrega
  // al catálogo y lo deja preseleccionado.
  crearProveedorRapido(): void {
    const nombre = this.nombreProveedorForm().trim();
    if (!nombre || this.procesandoProveedor()) {
      return;
    }
    this.procesandoProveedor.set(true);
    this.proveedoresService.crear({ nombre }).subscribe({
      next: (proveedor) => {
        this.procesandoProveedor.set(false);
        this.proveedores.update((lista) =>
          [...lista, proveedor].sort((a, b) => a.nombre.localeCompare(b.nombre)),
        );
        this.proveedorIdForm.set(proveedor.id);
        this.mostrarNuevoProveedor.set(false);
        this.nombreProveedorForm.set('');
      },
      error: (error: HttpErrorResponse) => {
        this.procesandoProveedor.set(false);
        this.errorFormulario.set(error.error?.error || 'No se pudo crear el proveedor.');
      },
    });
  }

  // Alta rápida de categoría sin salir del formulario de insumo — mismo
  // patrón que crearProveedorRapido(): la agrega al catálogo y la deja
  // preseleccionada.
  crearCategoriaRapida(): void {
    const nombre = this.nombreCategoriaForm().trim();
    if (!nombre || this.procesandoCategoria()) {
      return;
    }
    this.procesandoCategoria.set(true);
    this.insumosService.crearCategoria(nombre).subscribe({
      next: (categoria) => {
        this.procesandoCategoria.set(false);
        this.categorias.update((lista) => [...lista, categoria].sort((a, b) => a.id - b.id));
        this.categoriaIdForm.set(categoria.id);
        this.mostrarNuevaCategoria.set(false);
        this.nombreCategoriaForm.set('');
      },
      error: (error: HttpErrorResponse) => {
        this.procesandoCategoria.set(false);
        this.errorFormulario.set(error.error?.error || 'No se pudo crear la categoría.');
      },
    });
  }

  // ---- Movimientos (entrada / ajuste) ----

  abrirMovimiento(insumo: Insumo, tipo: 'entrada' | 'ajuste' | 'merma'): void {
    this.tipoMovimiento.set(tipo);
    this.insumoMovimiento.set(insumo);
    this.cantidadMovimientoForm.set(null);
    this.motivoMovimientoForm.set('');
    this.errorMovimiento.set('');
    this.costoTotalCompraForm.set(null);
    this.compraHistorialInsumo.set([]);
    // Por default se captura en la unidad "grande" (kg/L) cuando existe:
    // así se surte "2 kg de cebolla" en vez de "2000 g de cebolla".
    const opciones = opcionesSurtido(insumo.unidad_medida);
    this.unidadMovimientoForm.set(opciones[opciones.length - 1].valor);

    // Historial de compras (2026-10-31): solo tiene sentido para "entrada"
    // — se carga aparte para no pedirlo en ajuste/merma, que nunca lo usan.
    if (tipo === 'entrada') {
      this.cargandoCompraHistorial.set(true);
      this.insumosService.obtenerCompras(insumo.id).subscribe({
        next: (compras) => {
          this.compraHistorialInsumo.set(compras);
          this.cargandoCompraHistorial.set(false);
        },
        error: () => this.cargandoCompraHistorial.set(false),
      });
    }
  }

  cerrarMovimiento(): void {
    this.tipoMovimiento.set(null);
    this.insumoMovimiento.set(null);
  }

  puedeGuardarMovimiento(): boolean {
    if (this.procesandoMovimiento()) {
      return false;
    }
    const cantidad = this.cantidadMovimientoForm();
    if (this.tipoMovimiento() === 'ajuste') {
      // La cantidad es la existencia real (puede ser 0); debe haber diferencia.
      const diferencia = this.ajusteDiferencia();
      return (
        cantidad != null &&
        cantidad >= 0 &&
        !!diferencia &&
        this.motivoMovimientoForm().trim().length > 0
      );
    }
    if (cantidad == null || cantidad === 0) {
      return false;
    }
    // Una entrada siempre suma existencia; un ajuste puede ser negativo, pero
    // siempre necesita un motivo (es una corrección, no una operación de rutina).
    // Una merma es siempre positiva (cuánto se perdió) y también necesita motivo.
    if (
      (this.tipoMovimiento() === 'entrada' || this.tipoMovimiento() === 'merma') &&
      cantidad <= 0
    ) {
      return false;
    }
    if (
      (this.tipoMovimiento() === 'ajuste' || this.tipoMovimiento() === 'merma') &&
      this.motivoMovimientoForm().trim().length === 0
    ) {
      return false;
    }
    return true;
  }

  guardarMovimiento(): void {
    if (!this.puedeGuardarMovimiento()) {
      return;
    }
    const insumo = this.insumoMovimiento();
    const cantidad = this.cantidadMovimientoForm();
    if (!insumo || cantidad == null) {
      return;
    }

    this.procesandoMovimiento.set(true);
    this.errorMovimiento.set('');

    // Se manda siempre en la unidad BASE del insumo (la de consumo/receta):
    // si se capturó en kg/L, aquí se convierte a g/ml. El servidor nunca se
    // entera de en qué unidad se tecleó, solo recibe la cantidad ya en base.
    const factor =
      this.opcionesUnidadMovimiento().find((o) => o.valor === this.unidadMovimientoForm())
        ?.factor ?? 1;
    // En un ajuste se manda la DIFERENCIA contra la existencia actual.
    const cantidadBase =
      this.tipoMovimiento() === 'ajuste' ? (this.ajusteDiferencia() ?? 0) : cantidad * factor;

    // costoPorUnidadBasePreview ya hace la misma cuenta (costo total ÷
    // cantidadBase) que se necesita aquí — se reutiliza tal cual para que
    // lo que el formulario MUESTRA sea exactamente lo que se MANDA, nunca
    // dos cálculos separados que podrían desincronizarse.
    const costoPorUnidadBase = this.costoPorUnidadBasePreview();

    const motivo = this.motivoMovimientoForm().trim();
    const tipo = this.tipoMovimiento();
    const peticion =
      tipo === 'entrada'
        ? this.insumosService.registrarEntrada(
            insumo.id,
            cantidadBase,
            motivo || 'Entrada de mercancía',
            costoPorUnidadBase,
          )
        : tipo === 'merma'
          ? this.insumosService.registrarMerma(insumo.id, cantidadBase, motivo)
          : this.insumosService.registrarAjuste(insumo.id, cantidadBase, motivo);

    peticion.subscribe({
      next: () => {
        this.procesandoMovimiento.set(false);
        this.cerrarMovimiento();
        this.cargarInsumos();
        // Si el historial de este insumo estaba abierto, se refresca también.
        if (this.insumoHistorialId() === insumo.id) {
          this.cargarHistorial(insumo.id);
        }
      },
      error: (error: HttpErrorResponse) => {
        this.procesandoMovimiento.set(false);
        this.errorMovimiento.set(
          error.error?.error || 'Ocurrió un error al registrar el movimiento.',
        );
      },
    });
  }

  // ---- Historial ----

  alternarHistorial(insumo: Insumo): void {
    if (this.insumoHistorialId() === insumo.id) {
      this.insumoHistorialId.set(null);
      return;
    }
    this.insumoHistorialId.set(insumo.id);
    this.cargarHistorial(insumo.id);
  }

  private cargarHistorial(id: number): void {
    this.cargandoHistorial.set(true);
    this.insumosService.listarMovimientos(id).subscribe({
      next: (movimientos) => {
        this.historialMovimientos.set(movimientos);
        this.cargandoHistorial.set(false);
      },
      error: () => {
        this.cargandoHistorial.set(false);
      },
    });
  }

  // ---- Eliminar historial (solo administrador, acción irreversible) -------
  abrirEliminarHistorial(): void {
    this.mostrarEliminarHistorial.set(true);
    this.desdeEliminarHistorial.set('');
    this.hastaEliminarHistorial.set('');
    this.errorEliminarHistorial.set('');
    this.resultadoEliminarHistorial.set(null);
  }

  cerrarEliminarHistorial(): void {
    if (this.eliminandoHistorial()) return;
    this.mostrarEliminarHistorial.set(false);
  }

  puedeEliminarHistorial(): boolean {
    return (
      !!this.desdeEliminarHistorial() &&
      !!this.hastaEliminarHistorial() &&
      this.hastaEliminarHistorial() >= this.desdeEliminarHistorial() &&
      !this.eliminandoHistorial()
    );
  }

  confirmarEliminarHistorial(): void {
    if (!this.puedeEliminarHistorial()) return;
    this.eliminandoHistorial.set(true);
    this.errorEliminarHistorial.set('');
    this.insumosService
      .eliminarHistorial(this.desdeEliminarHistorial(), this.hastaEliminarHistorial())
      .subscribe({
        next: (respuesta) => {
          this.eliminandoHistorial.set(false);
          this.resultadoEliminarHistorial.set(
            `Se eliminaron ${respuesta.eliminados} movimiento(s) del rango indicado.`,
          );
          this.cargarInsumos();
        },
        error: (error: HttpErrorResponse) => {
          this.eliminandoHistorial.set(false);
          this.errorEliminarHistorial.set(
            error.error?.error || 'No se pudo eliminar el historial.',
          );
        },
      });
  }

  /** Abre el catálogo de embalajes (charolas, cajas, decoraciones), parte de Inventario. */
  irAEmbalajes(): void {
    this.router.navigate(['/embalajes']);
  }

  /** Abre "Comprar" (cierra la ventana de entrada primero). */
  irACompras(): void {
    this.cerrarMovimiento();
    this.abrirComprar();
  }

  volverAlDashboard(): void {
    this.router.navigate(['/dashboard']);
  }

  // ---- Captura rápida de costos --------------------------------------------
  abrirCapturaCostos(): void {
    this.mostrarCapturaCostos.set(true);
    this.busquedaCostos.set('');
    this.erroresCosto.set(new Map());
  }

  cerrarCapturaCostos(): void {
    this.mostrarCapturaCostos.set(false);
  }

  errorCostoDe(insumoId: number): string | undefined {
    return this.erroresCosto().get(insumoId);
  }

  // Se llama al salir del campo (blur) — compara contra el valor actual para
  // no mandar un PATCH si no cambió nada (ej. tocar el campo sin escribir).
  guardarCostoUnitario(insumo: Insumo, valorTexto: string): void {
    const texto = valorTexto.trim();
    const nuevoValor = texto === '' ? null : Number(texto);

    if (texto !== '' && (Number.isNaN(nuevoValor) || (nuevoValor as number) < 0)) {
      this.erroresCosto.update((mapa) => new Map(mapa).set(insumo.id, 'Debe ser un número ≥ 0.'));
      return;
    }
    if (nuevoValor === insumo.costo_unitario) {
      return;
    }

    this.guardandoCostoId.set(insumo.id);
    this.erroresCosto.update((mapa) => {
      const nuevo = new Map(mapa);
      nuevo.delete(insumo.id);
      return nuevo;
    });

    this.insumosService.actualizarCostoUnitario(insumo.id, nuevoValor).subscribe({
      next: (actualizado) => {
        this.guardandoCostoId.set(null);
        this.insumos.update((lista) =>
          lista.map((i) =>
            i.id === actualizado.id ? { ...i, costo_unitario: actualizado.costo_unitario } : i,
          ),
        );
      },
      error: (error: HttpErrorResponse) => {
        this.guardandoCostoId.set(null);
        this.erroresCosto.update((mapa) =>
          new Map(mapa).set(insumo.id, error.error?.error || 'No se pudo guardar.'),
        );
      },
    });
  }

  // =============================================================================
  // "Comprar" (2026-12-29) — reemplaza al módulo "Compras" (eliminado): qué
  // insumos ya están bajo su mínimo, agrupados por proveedor, con una
  // cantidad sugerida (el servidor repone hasta el doble del mínimo, ver
  // routes/compras.js) editable; de aquí se copia la lista, se abre
  // WhatsApp o se imprime un ticket. La gestión de Proveedores (que antes
  // vivía en esa misma pantalla, pestaña "Proveedores") se dobla aquí
  // también — ya no hay ningún otro lugar donde editar/desactivar uno.
  // =============================================================================
  mostrarComprar = signal(false);
  pestanaComprar = signal<'surtir' | 'proveedores'>('surtir');

  sugerenciasCompra = signal<SugerenciaCompra[]>([]);
  cargandoSugerenciasCompra = signal(true);
  errorSugerenciasCompra = signal('');
  // insumo_id → cantidad (texto) de los renglones SELECCIONADOS para la lista.
  seleccionCompra = signal<Map<number, string>>(new Map());
  avisoCopiadoCompra = signal('');
  comparandoInsumoCompra = signal<{ nombre: string; precios: PrecioProveedor[] } | null>(null);

  gruposComprar = computed<GrupoComprar[]>(() => {
    const mapa = new Map<number | null, GrupoComprar>();
    for (const s of this.sugerenciasCompra()) {
      const llave = s.proveedor_id;
      if (!mapa.has(llave)) {
        mapa.set(llave, {
          proveedorId: llave,
          proveedor: s.proveedor ?? 'Sin proveedor asignado',
          items: [],
        });
      }
      mapa.get(llave)!.items.push(s);
    }
    return [...mapa.values()];
  });

  abrirComprar(): void {
    this.mostrarComprar.set(true);
    this.pestanaComprar.set('surtir');
    this.cargarSugerenciasCompra();
    this.cargarProveedoresGestion();
  }

  cerrarComprar(): void {
    this.mostrarComprar.set(false);
    this.comparandoInsumoCompra.set(null);
    this.formProveedorGestion.set(null);
    this.proveedorGestionAEliminar.set(null);
  }

  cambiarPestanaComprar(p: 'surtir' | 'proveedores'): void {
    this.pestanaComprar.set(p);
  }

  cargarSugerenciasCompra(): void {
    this.cargandoSugerenciasCompra.set(true);
    this.errorSugerenciasCompra.set('');
    this.comprasService.sugerencias().subscribe({
      next: (lista) => {
        this.sugerenciasCompra.set(lista);
        // Por defecto se marca todo lo que tenga una cantidad sugerida mayor a 0.
        const mapa = new Map<number, string>();
        for (const s of lista) {
          if (s.cantidad_sugerida > 0) mapa.set(s.insumo_id, String(s.cantidad_sugerida));
        }
        this.seleccionCompra.set(mapa);
        this.cargandoSugerenciasCompra.set(false);
      },
      error: () => {
        this.errorSugerenciasCompra.set('No se pudo calcular lo que hay que surtir.');
        this.cargandoSugerenciasCompra.set(false);
      },
    });
  }

  estaSeleccionadoCompra(id: number): boolean {
    return this.seleccionCompra().has(id);
  }

  cantidadDeCompra(id: number): string {
    return this.seleccionCompra().get(id) ?? '';
  }

  alternarSeleccionCompra(s: SugerenciaCompra): void {
    this.seleccionCompra.update((m) => {
      const nuevo = new Map(m);
      if (nuevo.has(s.insumo_id)) nuevo.delete(s.insumo_id);
      else
        nuevo.set(
          s.insumo_id,
          String(s.cantidad_sugerida > 0 ? s.cantidad_sugerida : s.cantidad_minima),
        );
      return nuevo;
    });
  }

  cambiarCantidadCompra(id: number, texto: string): void {
    this.seleccionCompra.update((m) => new Map(m).set(id, texto));
  }

  seleccionadosDeCompra(grupo: GrupoComprar): number {
    return grupo.items.filter((i) => this.seleccionCompra().has(i.insumo_id)).length;
  }

  // Costo estimado del grupo (solo renglones seleccionados con costo conocido).
  estimadoDeCompra(grupo: GrupoComprar): number {
    let total = 0;
    for (const i of grupo.items) {
      const cant = Number(this.seleccionCompra().get(i.insumo_id));
      if (Number.isFinite(cant) && i.costo_unitario !== null) total += cant * i.costo_unitario;
    }
    return total;
  }

  // Texto del pedido de un proveedor, listo para pegarlo en WhatsApp o dictarlo por teléfono.
  textoListaCompra(grupo: GrupoComprar): string {
    const renglones: string[] = [];
    for (const i of grupo.items) {
      const texto = this.seleccionCompra().get(i.insumo_id);
      if (texto === undefined) continue;
      renglones.push(`- ${i.nombre}: ${texto} ${i.unidad_medida}`);
    }
    return 'Hola, necesito:\n' + renglones.join('\n');
  }

  /** Copia la lista de un proveedor al portapapeles. */
  async copiarListaCompra(grupo: GrupoComprar): Promise<void> {
    this.avisoCopiadoCompra.set('');
    try {
      await navigator.clipboard.writeText(this.textoListaCompra(grupo));
      this.avisoCopiadoCompra.set(`Lista de ${grupo.proveedor} copiada.`);
    } catch {
      this.avisoCopiadoCompra.set('No se pudo copiar. Anota la lista a mano.');
    }
  }

  /** Enlace de WhatsApp con la lista ya escrita (solo si el proveedor tiene teléfono). */
  enlaceWhatsAppCompra(grupo: GrupoComprar): string | null {
    const prov = this.proveedoresGestion().find((p) => p.id === grupo.proveedorId);
    const digitos = (prov?.telefono ?? '').replace(/\D/g, '');
    if (digitos.length < 10) return null;
    const numero = digitos.length === 10 ? '52' + digitos : digitos;
    return `https://wa.me/${numero}?text=${encodeURIComponent(this.textoListaCompra(grupo))}`;
  }

  verPreciosCompra(s: SugerenciaCompra): void {
    this.comprasService.precios(s.insumo_id).subscribe({
      next: (precios) => this.comparandoInsumoCompra.set({ nombre: s.nombre, precios }),
      error: () => this.comparandoInsumoCompra.set({ nombre: s.nombre, precios: [] }),
    });
  }

  // Ticket en texto plano de la lista de compra (2026-12-29): respaldo para
  // imprimir en cualquier impresora (incluida una térmica sin driver
  // gráfico) — mismo patrón de 32 columnas que el ticket de venta del POS
  // y el listado de retiros de Caja (ver core/ticket-formato.ts). Solo
  // incluye lo SELECCIONADO, agrupado por proveedor igual que en pantalla.
  textoPlanoCompra(): string {
    const filas: string[] = [];
    filas.push(centrar(sinAcentos(this.negocioService.datos().nombre.toUpperCase())));
    filas.push(LINEA_DOBLE);
    filas.push(centrar('LISTA DE COMPRA'));
    filas.push(LINEA_DOBLE);

    const grupos = this.gruposComprar().filter((g) => this.seleccionadosDeCompra(g) > 0);
    if (grupos.length === 0) {
      filas.push(sinAcentos('Nada seleccionado.'));
    } else {
      let totalEstimado = 0;
      for (const grupo of grupos) {
        filas.push(sinAcentos(grupo.proveedor.toUpperCase()));
        for (const item of grupo.items) {
          const cantidad = this.seleccionCompra().get(item.insumo_id);
          if (cantidad === undefined) continue;
          filas.push(sinAcentos(`- ${item.nombre}: ${cantidad} ${item.unidad_medida}`));
        }
        const estimado = this.estimadoDeCompra(grupo);
        if (estimado > 0) {
          totalEstimado += estimado;
          filas.push(sinAcentos(`  estimado ${dinero(estimado)}`));
        }
        filas.push(LINEA_SIMPLE);
      }
      if (totalEstimado > 0) {
        filas.push(sinAcentos(`Total estimado: ${dinero(totalEstimado)}`));
        filas.push(LINEA_SIMPLE);
      }
    }
    return filas.join('\n');
  }

  imprimirTicketCompra(): void {
    window.print();
  }

  // ===================== Proveedores (gestión, dobla aquí desde 2026-12-29) ====
  proveedoresGestion = signal<Proveedor[]>([]);
  cargandoProveedoresGestion = signal(true);
  formProveedorGestion = signal<{
    id: number | null;
    nombre: string;
    contacto: string;
    telefono: string;
  } | null>(null);
  guardandoProveedorGestion = signal(false);
  errorProveedorGestion = signal('');
  proveedorGestionAEliminar = signal<Proveedor | null>(null);
  errorEliminarProveedorGestion = signal('');
  resultadoEliminarProveedorGestion = signal<string | null>(null);

  // Siempre con todos=true: aquí hay que poder ver y reactivar los
  // desactivados, a diferencia del selector del formulario de insumo
  // (cargarProveedores(), solo activos).
  cargarProveedoresGestion(): void {
    this.cargandoProveedoresGestion.set(true);
    this.proveedoresService.listar(true).subscribe({
      next: (lista) => {
        this.proveedoresGestion.set(lista);
        this.cargandoProveedoresGestion.set(false);
      },
      error: () => this.cargandoProveedoresGestion.set(false),
    });
  }

  abrirFormProveedorGestion(p?: Proveedor): void {
    this.errorProveedorGestion.set('');
    this.formProveedorGestion.set({
      id: p?.id ?? null,
      nombre: p?.nombre ?? '',
      contacto: p?.contacto ?? '',
      telefono: p?.telefono ?? '',
    });
  }

  campoProveedorGestion(campo: 'nombre' | 'contacto' | 'telefono', texto: string): void {
    this.formProveedorGestion.update((f) => (f ? { ...f, [campo]: texto } : f));
  }

  guardarProveedorGestion(): void {
    const f = this.formProveedorGestion();
    if (!f || !f.nombre.trim()) {
      this.errorProveedorGestion.set('El nombre del proveedor es obligatorio.');
      return;
    }
    this.guardandoProveedorGestion.set(true);
    const datos = {
      nombre: f.nombre.trim(),
      contacto: f.contacto.trim(),
      telefono: f.telefono.trim(),
    };
    const peticion =
      f.id === null
        ? this.proveedoresService.crear(datos)
        : this.proveedoresService.editar(f.id, datos);
    peticion.subscribe({
      next: () => {
        this.guardandoProveedorGestion.set(false);
        this.formProveedorGestion.set(null);
        this.cargarProveedoresGestion();
        this.cargarProveedores(); // refresca también el selector del formulario de insumo
      },
      error: (e: HttpErrorResponse) => {
        this.guardandoProveedorGestion.set(false);
        this.errorProveedorGestion.set(e.error?.error || 'No se pudo guardar el proveedor.');
      },
    });
  }

  abrirEliminarProveedorGestion(p: Proveedor): void {
    this.errorEliminarProveedorGestion.set('');
    this.resultadoEliminarProveedorGestion.set(null);
    this.proveedorGestionAEliminar.set(p);
  }

  cerrarEliminarProveedorGestion(): void {
    this.proveedorGestionAEliminar.set(null);
  }

  confirmarEliminarProveedorGestion(): void {
    const p = this.proveedorGestionAEliminar();
    if (!p) return;
    this.proveedoresService.eliminar(p.id).subscribe({
      next: (resultado) => {
        this.cargarProveedoresGestion();
        this.cargarProveedores();
        if (resultado.desactivado) {
          this.resultadoEliminarProveedorGestion.set(
            resultado.mensaje ?? 'Ya tenía historial ligado — se desactivó en su lugar.',
          );
        } else {
          this.proveedorGestionAEliminar.set(null);
        }
      },
      error: (e: HttpErrorResponse) =>
        this.errorEliminarProveedorGestion.set(
          e.error?.error || 'No se pudo eliminar el proveedor.',
        ),
    });
  }

  reactivarProveedorGestion(p: Proveedor): void {
    this.proveedoresService.activar(p.id, true).subscribe({
      next: () => {
        this.cargarProveedoresGestion();
        this.cargarProveedores();
      },
      error: () => this.errorProveedorGestion.set('No se pudo reactivar el proveedor.'),
    });
  }
}
