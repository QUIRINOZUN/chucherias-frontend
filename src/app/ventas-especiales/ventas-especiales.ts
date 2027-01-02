// =============================================================================
// ventas-especiales/ventas-especiales.ts — AGENDAR Y COTIZAR
// =============================================================================
// Pantalla "Ventas especiales". Administrador, encargado y cajero (mismos
// roles que ya cobran en el POS). Dos vistas dentro del mismo componente
// (mismo patrón que recetario.ts/asistencias.ts: una señal decide cuál se
// muestra, los datos ya cargados no se vuelven a pedir al cambiar de vista):
//
//   'lista'   → la agenda: cotizaciones filtradas por fecha/estado/cliente,
//               ordenadas por fecha del evento (la más próxima primero).
//   'detalle' → crear una cotización nueva o editar una existente: datos del
//               cliente/evento + el menú completo para ir agregando
//               productos (categorías/búsqueda, igual criterio de filtrado
//               que ya usa pos.ts) + la lista de lo ya cotizado con su
//               total.
//
// IMPORTANTE: mientras está en 'cotizada'/'confirmada', esto NO es una venta
// real — es solo una cotización con fecha agendada, sin tocar caja ni
// inventario. El precio de cada producto SIEMPRE lo resuelve el servidor
// (routes/ventasEspeciales.js); aquí solo se muestra el precio ya resuelto
// que trae el catálogo, para que el total se vea correcto antes de guardar.
//
// "COBRAR Y ENTREGAR" (2026-12-29): cuando el evento se concreta, el botón
// del mismo nombre manda al POS con esta cotización (?venta_especial_id=X) —
// ahí se carga el carrito con los mismos productos y, al cobrar, routes/
// ventas.js registra una venta REAL ligada a esta cotización (descuenta
// inventario, pasa por Comandas si algún producto requiere cocina) y la
// marca 'entregada' sola. Por eso el estado 'entregada' ya NO se elige a
// mano desde las pastillas de arriba — solo lo pone el servidor cuando de
// verdad hubo un cobro.
// =============================================================================
import { Component, OnInit, computed, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth';
import { FocoDialogoDirective } from '../core/foco-dialogo';
import { CatalogoService, Categoria, Producto, Variante } from '../core/catalogo';
import { aplicarEstilosPersonalizados, obtenerEstiloCategoria } from '../pos/categoria-estilos';
import { ThemeService } from '../core/theme';
import { Embalaje, EmbalajesService } from '../core/embalajes';
import { InsumosService } from '../core/insumos';
import {
  IngredienteRemovible,
  obtenerIngredientesRemovibles,
  reconstruirIngredientesQuitados,
} from '../pos/producto-ingredientes';
import {
  GrupoEleccion,
  OpcionEleccion,
  obtenerEleccionesDeVariante,
  reconstruirEleccionesSeleccionadas,
} from '../pos/producto-elecciones';
import {
  VentasEspecialesService,
  VentaEspecialResumen,
  VentaEspecialDetalle,
  TipoVentaEspecial,
  EstadoVentaEspecial,
} from '../core/ventas-especiales';

// Un producto ya agregado a la cotización en construcción, antes de guardar
// (el precio_unitario real lo vuelve a resolver el servidor al guardar; el
// que se guarda aquí es solo para mostrar el total mientras se arma).
//
// `id` es un contador LOCAL (nunca viaja al servidor) — ver
// SIGUIENTE_ID_ITEM: necesario para el `track` del `@for` de esta lista.
// Sin un id estable, trackear por el objeto completo hace que Angular
// recree el nodo del DOM en cada +/-/nota (cada acción reemplaza el objeto
// vía spread) — mismo bug de pérdida de foco ya corregido antes en el
// carrito del POS (ver pos.ts, "Personalización por unidad, no por línea").
interface ItemFormulario {
  id: number;
  variante_id: number;
  productoNombre: string;
  varianteNombre: string;
  precio: number;
  cantidad: number;
  notas: string;
  // Personalización (Fase 2 del recetario, 2026-12-31) — mismo formato que
  // ya usa el carrito del POS (ver pos.ts, ItemCarrito): permite registrar
  // desde aquí "alitas con salsa Buffalo, sin apio", sin esperar al día de
  // "Cobrar y entregar" — y esa misma elección se precarga al POS entonces
  // (ver pos.ts, cargarCotizacionParaCobrar()).
  ingredientesQuitados: IngredienteRemovible[];
  eleccionesSeleccionadas: OpcionEleccion[];
}

let siguienteIdItem = 1;

const TIPOS: { valor: TipoVentaEspecial; etiqueta: string }[] = [
  { valor: 'desayuno', etiqueta: 'Desayuno' },
  { valor: 'comida', etiqueta: 'Comida' },
  { valor: 'sorpresa', etiqueta: 'Sorpresa especial' },
  { valor: 'otro', etiqueta: 'Otro' },
];

const ESTADOS: { valor: EstadoVentaEspecial; etiqueta: string }[] = [
  { valor: 'cotizada', etiqueta: 'Cotizada' },
  { valor: 'confirmada', etiqueta: 'Confirmada' },
  { valor: 'entregada', etiqueta: 'Entregada' },
  { valor: 'cancelada', etiqueta: 'Cancelada' },
];

// "AAAA-MM-DD" en hora LOCAL — nunca toISOString(), que corre la fecha un
// día con el offset negativo de México (mismo criterio que usa todo el
// backend y reportes.ts/nomina.ts).
function formatoFechaLocal(fecha: Date): string {
  const anio = fecha.getFullYear();
  const mes = String(fecha.getMonth() + 1).padStart(2, '0');
  const dia = String(fecha.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
}

@Component({
  selector: 'app-ventas-especiales',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, FocoDialogoDirective],
  templateUrl: './ventas-especiales.html',
  styleUrl: './ventas-especiales.css',
})
export class VentasEspecialesComponent implements OnInit {
  readonly tipos = TIPOS;
  readonly estados = ESTADOS;
  estiloCategoria = obtenerEstiloCategoria;

  vista = signal<'lista' | 'detalle'>('lista');

  // ---------------------------------------------------------------------------
  // LISTA (agenda)
  // ---------------------------------------------------------------------------
  lista = signal<VentaEspecialResumen[]>([]);
  cargandoLista = signal(true);
  errorLista = signal('');

  // Por default se ve desde hoy en adelante (una agenda, no un histórico
  // completo) — a diferencia de Mermas/Reportes/Asistencias, donde "sin
  // filtros" es TODO el histórico: aquí lo útil de entrada es "qué viene",
  // no todo lo que ya pasó. "Limpiar filtros" sí vacía la fecha por
  // completo, para ver también las cotizaciones de antes de hoy.
  filtroDesde = signal(formatoFechaLocal(new Date()));
  filtroHasta = signal('');
  filtroEstado = signal<EstadoVentaEspecial | null>(null);
  busqueda = signal('');

  hayFiltros = computed(
    () =>
      !!this.filtroDesde() || !!this.filtroHasta() || !!this.filtroEstado() || !!this.busqueda(),
  );

  private consultaLista?: Subscription;
  private temporizadorBusqueda?: ReturnType<typeof setTimeout>;

  // ---------------------------------------------------------------------------
  // DETALLE (crear/editar)
  // ---------------------------------------------------------------------------
  // null = creando una cotización nueva; con valor = editando esa cotización.
  ventaEditando = signal<VentaEspecialDetalle | null>(null);

  clienteNombreForm = signal('');
  clienteTelefonoForm = signal('');
  clienteDireccionForm = signal('');
  tipoForm = signal<TipoVentaEspecial>('otro');
  fechaEventoForm = signal('');
  horaEventoForm = signal('');
  notasForm = signal('');
  estadoForm = signal<EstadoVentaEspecial>('cotizada');

  itemsForm = signal<ItemFormulario[]>([]);

  // ---- Personalización de cada línea (Quitar / Elección), mismo patrón que
  // el carrito del POS (ver pos.ts) — signal con el id de ItemFormulario
  // cuyo panel/picker está abierto; null = todos colapsados. ----
  personalizacionAbiertaPara = signal<number | null>(null);
  quitarAbiertoPara = signal<number | null>(null);
  eleccionAbiertaPara = signal<number | null>(null);
  // Se expone tal cual para que la plantilla consulte los ingredientes
  // removibles de cada producto (mismo patrón que pos.ts).
  ingredientesDisponibles = obtenerIngredientesRemovibles;
  // RF-16: nombre de insumo → cargo extra (ver GET /api/insumos/costos-extra).
  costosExtraPorInsumo = signal<Map<string, number>>(new Map());

  guardando = signal(false);
  errorGuardar = signal('');

  // Eliminar (solo al editar una cotización ya guardada, sin importar su
  // estado — se puede borrar lo mismo una "cotizada" que una "cancelada").
  mostrarConfirmarEliminar = signal(false);
  eliminando = signal(false);
  errorEliminarCotizacion = signal('');

  // ---- Catálogo (todos los productos del menú, igual fuente que el POS) ----
  categorias = signal<Categoria[]>([]);
  productos = signal<Producto[]>([]);
  catalogoCargado = signal(false);
  categoriaSeleccionada = signal<number | null>(null);
  busquedaProducto = signal('');
  productoAbierto = signal<Producto | null>(null);

  productosFiltrados = computed(() => {
    const productos = this.productos().filter((p) => p.activo);
    const texto = this.busquedaProducto().trim().toLowerCase();
    if (texto) {
      return productos.filter((p) => p.nombre.toLowerCase().includes(texto));
    }
    const categoriaId = this.categoriaSeleccionada();
    return categoriaId ? productos.filter((p) => p.categoria_id === categoriaId) : productos;
  });

  totalCotizacion = computed(() =>
    this.itemsForm().reduce(
      (suma, item) => suma + (item.precio + this.costoExtraDeLinea(item)) * item.cantidad,
      0,
    ),
  );

  puedeGuardar = computed(
    () =>
      this.clienteNombreForm().trim().length > 0 &&
      !!this.fechaEventoForm() &&
      this.itemsForm().length > 0,
  );

  // ---- Eliminar historial (2026-10-29): solo administrador, irreversible ----
  esAdministrador = computed(() => this.authService.usuarioActual()?.rol === 'administrador');
  mostrarEliminarHistorial = signal(false);
  desdeEliminarHistorial = signal('');
  hastaEliminarHistorial = signal('');
  eliminandoHistorial = signal(false);
  errorEliminarHistorial = signal('');
  resultadoEliminarHistorial = signal<string | null>(null);

  // Embalaje y decoraciones de la cotización (2026-11-17): catálogo de ventas especiales y cuántos de cada uno.
  embalajesCatalogo = signal<Embalaje[]>([]);
  embalajeSeleccion = signal<Map<number, number>>(new Map());
  embalajesDeClase = (clase: 'embalaje' | 'decoracion') =>
    computed(() => this.embalajesCatalogo().filter((e) => (e.clase ?? 'embalaje') === clase));
  soloEmbalajes = this.embalajesDeClase('embalaje');
  soloDecoraciones = this.embalajesDeClase('decoracion');

  cantidadEmbalaje(id: number): number {
    return this.embalajeSeleccion().get(id) ?? 0;
  }

  sumarEmbalaje(e: Embalaje): void {
    this.embalajeSeleccion.update((m) =>
      new Map(m).set(e.id, Math.min((m.get(e.id) ?? 0) + 1, 500)),
    );
  }

  restarEmbalaje(e: Embalaje): void {
    this.embalajeSeleccion.update((m) => {
      const nuevo = new Map(m);
      const cant = (nuevo.get(e.id) ?? 0) - 1;
      if (cant <= 0) nuevo.delete(e.id);
      else nuevo.set(e.id, cant);
      return nuevo;
    });
  }

  constructor(
    private ventasEspecialesService: VentasEspecialesService,
    private catalogoService: CatalogoService,
    private embalajesService: EmbalajesService,
    private insumosService: InsumosService,
    private authService: AuthService,
    public themeService: ThemeService,
    private router: Router,
  ) {}

  // Los filtros de fecha, categoría y similares viven detrás del botón "Filtros";
  // la búsqueda y los rangos rápidos siempre están a la vista.
  filtrosAbiertos = signal(false);

  alternarFiltros(): void {
    this.filtrosAbiertos.set(!this.filtrosAbiertos());
  }

  ngOnInit(): void {
    this.cargarLista();
    // RF-16, igual que pos.ts: falla en silencio si no responde, el selector
    // de elección sigue funcionando sin mostrar ningún cargo extra.
    this.insumosService.obtenerCostosExtra().subscribe({
      next: (filas) => {
        const mapa = new Map<string, number>();
        for (const fila of filas) {
          mapa.set(fila.nombre, Number(fila.costo_extra));
        }
        this.costosExtraPorInsumo.set(mapa);
      },
      error: () => {},
    });
  }

  // Cargo extra de UN insumo, o 0 si no tiene.
  costoExtraInsumo(nombreInsumo: string): number {
    return this.costosExtraPorInsumo().get(nombreInsumo) ?? 0;
  }

  // Suma de los cargos extra de las opciones ya elegidas en una línea.
  costoExtraDeLinea(item: ItemFormulario): number {
    return item.eleccionesSeleccionadas.reduce(
      (suma, opcion) => suma + this.costoExtraInsumo(opcion.insumo),
      0,
    );
  }

  // Subtotal de una línea, con cargos extra ya incluidos — mismo criterio
  // que subtotalLinea() de pos.ts, para que el total no se vea distinto al
  // que de verdad cobraría el servidor si esto se "Cobra y entrega".
  subtotalItem(item: ItemFormulario): number {
    return (item.precio + this.costoExtraDeLinea(item)) * item.cantidad;
  }

  // ---------------------------------------------------------------------------
  // LISTA
  // ---------------------------------------------------------------------------
  cargarLista(): void {
    // Si se cambia un filtro antes de que responda la consulta anterior, se
    // cancela: una respuesta vieja y lenta no debe pisar el resultado actual
    // (mismo criterio que ya usa reportes.ts/mermas.ts/nomina.ts).
    this.consultaLista?.unsubscribe();
    this.cargandoLista.set(true);
    this.errorLista.set('');

    this.consultaLista = this.ventasEspecialesService
      .listar({
        desde: this.filtroDesde(),
        hasta: this.filtroHasta(),
        estado: this.filtroEstado() ?? undefined,
        buscar: this.busqueda(),
      })
      .subscribe({
        next: (lista) => {
          this.lista.set(lista);
          this.cargandoLista.set(false);
        },
        error: (error: HttpErrorResponse) => {
          this.errorLista.set(
            error.status === 0
              ? 'No se pudo conectar con el servidor. Verifica tu conexión a Internet.'
              : error.error?.error || 'No se pudo cargar la agenda.',
          );
          this.cargandoLista.set(false);
        },
      });
  }

  cambiarDesde(valor: string): void {
    this.filtroDesde.set(valor);
    this.cargarLista();
  }

  cambiarHasta(valor: string): void {
    this.filtroHasta.set(valor);
    this.cargarLista();
  }

  // Accesos rápidos (2026-10-31, "alerta de pedidos para hoy / fecha
  // próxima a cotización"): mismo criterio que los de Reportes/Nómina/
  // Gastos — llenan desde/hasta solos en vez de teclear la fecha a mano.
  filtrarHoy(): void {
    const hoy = formatoFechaLocal(new Date());
    this.filtroDesde.set(hoy);
    this.filtroHasta.set(hoy);
    this.cargarLista();
  }

  filtrarProximosDias(): void {
    const hoy = new Date();
    const en3Dias = new Date(hoy);
    en3Dias.setDate(hoy.getDate() + 3);
    this.filtroDesde.set(formatoFechaLocal(hoy));
    this.filtroHasta.set(formatoFechaLocal(en3Dias));
    this.cargarLista();
  }

  seleccionarEstado(estado: EstadoVentaEspecial | null): void {
    this.filtroEstado.set(estado);
    this.cargarLista();
  }

  // Espera 300 ms sin teclear antes de consultar (mismo criterio que el
  // typeahead de clientes) — no se consulta en cada tecla.
  actualizarBusqueda(valor: string): void {
    this.busqueda.set(valor);
    clearTimeout(this.temporizadorBusqueda);
    this.temporizadorBusqueda = setTimeout(() => this.cargarLista(), 300);
  }

  limpiarFiltros(): void {
    this.filtroDesde.set('');
    this.filtroHasta.set('');
    this.filtroEstado.set(null);
    this.busqueda.set('');
    this.cargarLista();
  }

  // Hoja de calendario de la invitación: mes abreviado y día del evento
  // (fecha_evento llega como AAAA-MM-DD).
  mesCorto(fecha: string): string {
    const meses = [
      'ENE',
      'FEB',
      'MAR',
      'ABR',
      'MAY',
      'JUN',
      'JUL',
      'AGO',
      'SEP',
      'OCT',
      'NOV',
      'DIC',
    ];
    return meses[Number(fecha.slice(5, 7)) - 1] ?? '';
  }

  diaDe(fecha: string): string {
    return String(Number(fecha.slice(8, 10)));
  }

  etiquetaTipo(tipo: TipoVentaEspecial): string {
    return this.tipos.find((t) => t.valor === tipo)?.etiqueta ?? tipo;
  }

  etiquetaEstado(estado: EstadoVentaEspecial): string {
    return this.estados.find((e) => e.valor === estado)?.etiqueta ?? estado;
  }

  // ---------------------------------------------------------------------------
  // DETALLE: abrir/cerrar
  // ---------------------------------------------------------------------------
  abrirNuevaCotizacion(): void {
    this.ventaEditando.set(null);
    this.clienteNombreForm.set('');
    this.clienteTelefonoForm.set('');
    this.clienteDireccionForm.set('');
    this.tipoForm.set('otro');
    this.fechaEventoForm.set('');
    this.horaEventoForm.set('');
    this.notasForm.set('');
    this.estadoForm.set('cotizada');
    this.itemsForm.set([]);
    this.embalajeSeleccion.set(new Map());
    this.errorGuardar.set('');
    this.cargarEmbalajes();
    this.cargarCatalogoSiHaceFalta();
    this.vista.set('detalle');
  }

  // Catálogo de embalaje y decoraciones para ventas especiales; si falla, el formulario sigue sin esa sección.
  private cargarEmbalajes(): void {
    this.embalajesService.listar('especial').subscribe({
      next: (l) => this.embalajesCatalogo.set(l),
      error: () => this.embalajesCatalogo.set([]),
    });
  }

  abrirEditarCotizacion(resumen: VentaEspecialResumen): void {
    this.errorGuardar.set('');
    this.cargarEmbalajes();
    this.cargarCatalogoSiHaceFalta();
    this.vista.set('detalle');
    this.ventasEspecialesService.obtener(resumen.id).subscribe({
      next: (venta) => {
        this.ventaEditando.set(venta);
        this.clienteNombreForm.set(venta.cliente_nombre);
        this.clienteTelefonoForm.set(venta.cliente_telefono ?? '');
        this.clienteDireccionForm.set(venta.cliente_direccion ?? '');
        this.tipoForm.set(venta.tipo);
        this.fechaEventoForm.set(venta.fecha_evento);
        this.horaEventoForm.set(venta.hora_evento?.slice(0, 5) ?? '');
        this.notasForm.set(venta.notas ?? '');
        this.estadoForm.set(venta.estado);
        this.embalajeSeleccion.set(
          new Map((venta.embalajes ?? []).map((e) => [e.insumo_id, e.cantidad])),
        );
        this.itemsForm.set(
          venta.items.map((item) => ({
            id: siguienteIdItem++,
            variante_id: item.variante_id,
            productoNombre: item.producto_nombre,
            varianteNombre: item.variante_nombre,
            precio: item.precio_unitario,
            cantidad: item.cantidad,
            notas: item.notas ?? '',
            ingredientesQuitados: reconstruirIngredientesQuitados(
              item.insumos_quitados ?? [],
              item.producto_nombre,
              item.variante_nombre,
            ),
            eleccionesSeleccionadas: reconstruirEleccionesSeleccionadas(
              item.insumos_elegidos ?? [],
              item.variante_id,
            ),
          })),
        );
      },
      error: (error: HttpErrorResponse) => {
        this.errorGuardar.set(error.error?.error || 'No se pudo cargar la cotización.');
      },
    });
  }

  volverALista(): void {
    this.vista.set('lista');
    this.cargarLista();
  }

  // "Cobrar y entregar" (2026-12-29): manda al POS con esta cotización —
  // ahí se carga el carrito con estos mismos productos y, al cobrar, se
  // registra la venta real y esta cotización queda "Entregada" sola (ver
  // pos.ts). No guarda nada aquí: si el cajero cancela desde el POS sin
  // cobrar, la cotización se queda exactamente como estaba.
  cobrarYEntregar(): void {
    const venta = this.ventaEditando();
    if (!venta) return;
    this.router.navigate(['/pos'], { queryParams: { venta_especial_id: venta.id } });
  }

  private cargarCatalogoSiHaceFalta(): void {
    if (this.catalogoCargado()) return;
    this.catalogoService.obtenerCategorias().subscribe({
      next: (categorias) => {
        this.categorias.set(categorias);
        // Icono/color personalizados (2026-10-31) — ver categoria-estilos.ts.
        aplicarEstilosPersonalizados(categorias);
      },
      error: () => {
        // Las categorías son solo para los chips de filtro; sin ellas el
        // buscador de productos sigue funcionando igual.
      },
    });
    this.catalogoService.obtenerProductos().subscribe({
      next: (productos) => {
        this.productos.set(productos);
        this.catalogoCargado.set(true);
      },
      error: () => {
        this.errorGuardar.set('No se pudo cargar el menú. Intenta de nuevo.');
      },
    });
  }

  // ---------------------------------------------------------------------------
  // DETALLE: catálogo
  // ---------------------------------------------------------------------------
  seleccionarCategoriaProducto(categoriaId: number | null): void {
    this.categoriaSeleccionada.set(categoriaId);
    this.busquedaProducto.set('');
  }

  actualizarBusquedaProducto(valor: string): void {
    this.busquedaProducto.set(valor);
  }

  abrirSelectorVariante(producto: Producto): void {
    this.productoAbierto.set(producto);
  }

  cerrarSelectorVariante(): void {
    this.productoAbierto.set(null);
  }

  // Si la variante ya estaba en la lista (misma línea exacta, sin notas ni
  // personalización propia todavía), solo le sube la cantidad en vez de
  // duplicar la fila — mismo criterio de "apilar" que ya usa pos.ts al
  // agregar algo repetido.
  agregarVariante(producto: Producto, variante: Variante): void {
    const existente = this.itemsForm().find(
      (item) =>
        item.variante_id === variante.id &&
        !item.notas &&
        item.ingredientesQuitados.length === 0 &&
        item.eleccionesSeleccionadas.length === 0,
    );
    if (existente) {
      this.itemsForm.update((items) =>
        items.map((item) =>
          item.id === existente.id ? { ...item, cantidad: item.cantidad + 1 } : item,
        ),
      );
    } else {
      this.itemsForm.update((items) => [
        ...items,
        {
          id: siguienteIdItem++,
          variante_id: variante.id,
          productoNombre: producto.nombre,
          varianteNombre: variante.nombre,
          precio: variante.precio,
          cantidad: 1,
          notas: '',
          ingredientesQuitados: [],
          eleccionesSeleccionadas: [],
        },
      ]);
    }
    this.cerrarSelectorVariante();
  }

  // ---------------------------------------------------------------------------
  // DETALLE: productos ya cotizados
  // ---------------------------------------------------------------------------
  incrementarItem(item: ItemFormulario): void {
    this.itemsForm.update((items) =>
      items.map((i) => (i.id === item.id ? { ...i, cantidad: i.cantidad + 1 } : i)),
    );
  }

  decrementarItem(item: ItemFormulario): void {
    if (item.cantidad <= 1) {
      this.quitarItem(item);
      return;
    }
    this.itemsForm.update((items) =>
      items.map((i) => (i.id === item.id ? { ...i, cantidad: i.cantidad - 1 } : i)),
    );
  }

  actualizarNotaItem(item: ItemFormulario, texto: string): void {
    this.itemsForm.update((items) =>
      items.map((i) => (i.id === item.id ? { ...i, notas: texto } : i)),
    );
  }

  quitarItem(item: ItemFormulario): void {
    this.itemsForm.update((items) => items.filter((i) => i.id !== item.id));
  }

  // ---------------------------------------------------------------------------
  // DETALLE: personalización de cada línea (Quitar ingredientes / Elección
  // de salsa-topping-dip) — mismo patrón EXACTO que el carrito del POS (ver
  // pos.ts), reutilizado aquí para que una cotización por teléfono/en
  // persona pueda registrar la misma personalización estructurada, no solo
  // una nota de texto libre.
  // ---------------------------------------------------------------------------

  // Expande/colapsa el panel de personalización de una línea. Al colapsar
  // se cierran también los pickers internos.
  alternarPersonalizacion(item: ItemFormulario): void {
    const colapsando = this.personalizacionAbiertaPara() === item.id;
    this.personalizacionAbiertaPara.set(colapsando ? null : item.id);
    if (colapsando) {
      if (this.quitarAbiertoPara() === item.id) {
        this.quitarAbiertoPara.set(null);
      }
      if (this.eleccionAbiertaPara() === item.id) {
        this.eleccionAbiertaPara.set(null);
      }
    }
  }

  // Abre/cierra la lista de casillas de "Quitar" (solo una a la vez, nunca
  // junto con el selector de elección).
  alternarPickerQuitar(item: ItemFormulario): void {
    this.quitarAbiertoPara.update((actual) => (actual === item.id ? null : item.id));
    if (this.eleccionAbiertaPara() === item.id) {
      this.eleccionAbiertaPara.set(null);
    }
  }

  estaQuitado(item: ItemFormulario, ingrediente: IngredienteRemovible): boolean {
    return item.ingredientesQuitados.some((i) => i.insumo === ingrediente.insumo);
  }

  alternarIngredienteQuitado(item: ItemFormulario, ingrediente: IngredienteRemovible): void {
    this.itemsForm.update((items) =>
      items.map((i) => {
        if (i.id !== item.id) {
          return i;
        }
        const yaEsta = i.ingredientesQuitados.some((ing) => ing.insumo === ingrediente.insumo);
        return {
          ...i,
          ingredientesQuitados: yaEsta
            ? i.ingredientesQuitados.filter((ing) => ing.insumo !== ingrediente.insumo)
            : [...i.ingredientesQuitados, ingrediente],
        };
      }),
    );
  }

  // El único grupo de elección de la variante de esta línea, o null si no
  // tiene (mismo criterio que pos.ts: hoy ningún producto tiene más de uno).
  grupoEleccion(varianteId: number): GrupoEleccion | null {
    return obtenerEleccionesDeVariante(varianteId)[0] ?? null;
  }

  alternarPickerEleccion(item: ItemFormulario): void {
    this.eleccionAbiertaPara.update((actual) => (actual === item.id ? null : item.id));
    if (this.quitarAbiertoPara() === item.id) {
      this.quitarAbiertoPara.set(null);
    }
  }

  estaElegido(item: ItemFormulario, opcion: OpcionEleccion): boolean {
    return item.eleccionesSeleccionadas.some((e) => e.insumo === opcion.insumo);
  }

  cantidadElegida(item: ItemFormulario, opcion: OpcionEleccion): number {
    return item.eleccionesSeleccionadas.filter((e) => e.insumo === opcion.insumo).length;
  }

  totalElegidoGrupo(item: ItemFormulario, grupo: GrupoEleccion): number {
    const insumosDelGrupo = new Set(grupo.opciones.map((o) => o.insumo));
    return item.eleccionesSeleccionadas.filter((e) => insumosDelGrupo.has(e.insumo)).length;
  }

  incrementarEleccionRepetible(
    item: ItemFormulario,
    grupo: GrupoEleccion,
    opcion: OpcionEleccion,
  ): void {
    this.itemsForm.update((items) =>
      items.map((i) => {
        if (i.id !== item.id || this.totalElegidoGrupo(i, grupo) >= grupo.seleccionesPermitidas) {
          return i;
        }
        return { ...i, eleccionesSeleccionadas: [...i.eleccionesSeleccionadas, opcion] };
      }),
    );
  }

  decrementarEleccionRepetible(
    item: ItemFormulario,
    grupo: GrupoEleccion,
    opcion: OpcionEleccion,
  ): void {
    this.itemsForm.update((items) =>
      items.map((i) => {
        if (i.id !== item.id) {
          return i;
        }
        const indice = i.eleccionesSeleccionadas.findIndex((e) => e.insumo === opcion.insumo);
        if (indice === -1) {
          return i;
        }
        const copia = [...i.eleccionesSeleccionadas];
        copia.splice(indice, 1);
        return { ...i, eleccionesSeleccionadas: copia };
      }),
    );
  }

  alternarEleccion(item: ItemFormulario, grupo: GrupoEleccion, opcion: OpcionEleccion): void {
    this.itemsForm.update((items) =>
      items.map((i) => {
        if (i.id !== item.id) {
          return i;
        }
        const insumosDelGrupo = new Set(grupo.opciones.map((o) => o.insumo));
        const yaElegido = i.eleccionesSeleccionadas.some((e) => e.insumo === opcion.insumo);

        if (yaElegido) {
          return {
            ...i,
            eleccionesSeleccionadas: i.eleccionesSeleccionadas.filter(
              (e) => e.insumo !== opcion.insumo,
            ),
          };
        }

        const fueraDelGrupo = i.eleccionesSeleccionadas.filter(
          (e) => !insumosDelGrupo.has(e.insumo),
        );
        const dentroDelGrupo = i.eleccionesSeleccionadas.filter((e) =>
          insumosDelGrupo.has(e.insumo),
        );

        if (grupo.seleccionesPermitidas === 1) {
          return { ...i, eleccionesSeleccionadas: [...fueraDelGrupo, opcion] };
        }
        if (dentroDelGrupo.length >= grupo.seleccionesPermitidas) {
          return i;
        }
        return { ...i, eleccionesSeleccionadas: [...fueraDelGrupo, ...dentroDelGrupo, opcion] };
      }),
    );
  }

  // true si la línea ya tiene al menos el mínimo de elecciones que su
  // variante requiere (o si no requiere ninguna) — una cotización SÍ se
  // puede guardar incompleta (no es un cobro real todavía), así que esto
  // solo alimenta el aviso visual, nunca bloquea "Guardar cambios".
  personalizacionCompleta(item: ItemFormulario): boolean {
    const grupo = this.grupoEleccion(item.variante_id);
    if (!grupo) {
      return true;
    }
    const minimo = grupo.minimoSelecciones ?? grupo.seleccionesPermitidas;
    return this.totalElegidoGrupo(item, grupo) >= minimo;
  }

  // Resumen de "Sin: ... · Con: ..." para el renglón colapsado — mismo
  // criterio que notaCompleta() de pos.ts, agrupando repetidos ("Nutella
  // ×2") y mostrando el cargo extra (RF-16) junto al nombre.
  notaResumenItem(item: ItemFormulario): string {
    const partes: string[] = [];
    if (item.ingredientesQuitados.length > 0) {
      partes.push('Sin: ' + item.ingredientesQuitados.map((i) => i.display).join(', '));
    }
    if (item.eleccionesSeleccionadas.length > 0) {
      const conteos = new Map<string, { display: string; cantidad: number; costoExtra: number }>();
      for (const eleccion of item.eleccionesSeleccionadas) {
        const actual = conteos.get(eleccion.insumo);
        if (actual) {
          actual.cantidad += 1;
        } else {
          conteos.set(eleccion.insumo, {
            display: eleccion.display,
            cantidad: 1,
            costoExtra: this.costoExtraInsumo(eleccion.insumo),
          });
        }
      }
      const texto = [...conteos.values()]
        .map((c) => {
          const nombre = c.cantidad > 1 ? `${c.display} ×${c.cantidad}` : c.display;
          return c.costoExtra > 0
            ? `${nombre} (+${(c.costoExtra * c.cantidad).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })})`
            : nombre;
        })
        .join(', ');
      partes.push('Con: ' + texto);
    }
    if (item.notas.trim()) {
      partes.push(item.notas.trim());
    }
    return partes.join(' · ');
  }

  // ---------------------------------------------------------------------------
  // DETALLE: guardar
  // ---------------------------------------------------------------------------
  guardarCotizacion(): void {
    if (!this.puedeGuardar()) return;

    const items = this.itemsForm().map((item) => ({
      variante_id: item.variante_id,
      cantidad: item.cantidad,
      notas: item.notas.trim() || null,
      insumos_quitados: item.ingredientesQuitados.map((i) => i.insumo),
      insumos_elegidos: item.eleccionesSeleccionadas.map((e) => ({
        insumo: e.insumo,
        cantidad: e.cantidad,
        unidad_medida: e.unidad,
      })),
    }));

    this.guardando.set(true);
    this.errorGuardar.set('');

    const payload = {
      cliente_nombre: this.clienteNombreForm().trim(),
      cliente_telefono: this.clienteTelefonoForm().trim() || null,
      cliente_direccion: this.clienteDireccionForm().trim() || null,
      tipo: this.tipoForm(),
      fecha_evento: this.fechaEventoForm(),
      hora_evento: this.horaEventoForm() || null,
      notas: this.notasForm().trim() || null,
      items,
      embalajes: [...this.embalajeSeleccion().entries()].map(([insumo_id, cantidad]) => ({
        insumo_id,
        cantidad,
      })),
    };

    const ventaActual = this.ventaEditando();
    const peticion = ventaActual
      ? this.ventasEspecialesService.editar(ventaActual.id, {
          ...payload,
          estado: this.estadoForm(),
        })
      : this.ventasEspecialesService.crear(payload);

    peticion.subscribe({
      next: () => {
        this.guardando.set(false);
        this.volverALista();
      },
      error: (error: HttpErrorResponse) => {
        this.guardando.set(false);
        this.errorGuardar.set(error.error?.error || 'No se pudo guardar la cotización.');
      },
    });
  }

  volverAlDashboard(): void {
    this.router.navigate(['/dashboard']);
  }

  // ---------------------------------------------------------------------------
  // DETALLE: eliminar
  // ---------------------------------------------------------------------------
  abrirConfirmarEliminar(): void {
    this.mostrarConfirmarEliminar.set(true);
    this.errorEliminarCotizacion.set('');
  }

  cerrarConfirmarEliminar(): void {
    if (this.eliminando()) return;
    this.mostrarConfirmarEliminar.set(false);
  }

  confirmarEliminar(): void {
    const venta = this.ventaEditando();
    if (!venta || this.eliminando()) return;

    this.eliminando.set(true);
    this.errorEliminarCotizacion.set('');
    this.ventasEspecialesService.eliminar(venta.id).subscribe({
      next: () => {
        this.eliminando.set(false);
        this.mostrarConfirmarEliminar.set(false);
        this.volverALista();
      },
      error: (error: HttpErrorResponse) => {
        this.eliminando.set(false);
        this.errorEliminarCotizacion.set(
          error.error?.error || 'No se pudo eliminar la cotización.',
        );
      },
    });
  }

  // ---- Eliminar historial (solo administrador, acción irreversible) -------
  // Borra TODAS las cotizaciones del rango (por fecha_evento), sin importar
  // su estado — a diferencia de eliminar() de arriba (una a la vez).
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
    this.ventasEspecialesService
      .eliminarHistorial(this.desdeEliminarHistorial(), this.hastaEliminarHistorial())
      .subscribe({
        next: (respuesta) => {
          this.eliminandoHistorial.set(false);
          this.resultadoEliminarHistorial.set(
            `Se eliminaron ${respuesta.eliminados} cotización(es) del rango indicado.`,
          );
          this.cargarLista();
        },
        error: (error: HttpErrorResponse) => {
          this.eliminandoHistorial.set(false);
          this.errorEliminarHistorial.set(
            error.error?.error || 'No se pudo eliminar el historial.',
          );
        },
      });
  }
}
