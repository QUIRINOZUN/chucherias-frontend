// =============================================================================
// mermas/mermas.ts — REPORTE CONSOLIDADO DE MERMAS
// =============================================================================
// Pantalla "Mermas". Solo administrador y encargado (información financiera,
// RNF-03). Antes de esta pantalla, las mermas solo se veían dispersas: las de
// PRODUCTO (venta cancelada) en el badge de cada venta en "Ventas de hoy", y
// las de INSUMO (manual, o por no rescatar algo al cancelar en 'preparando')
// en el historial de movimientos de cada insumo, uno por uno, en Inventario.
// Aquí se consultan juntas, con filtros de fecha y tipo.
//
// Sin filtros por default se ve TODO el historial (mismo criterio que el
// historial de cortes de caja) — los filtros de fecha/tipo lo acotan.
// =============================================================================
import { Component, OnInit, computed, signal } from '@angular/core';
import { CurrencyPipe, DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Subscription } from 'rxjs';
import { Router, RouterLink } from '@angular/router';
import { AuthService } from '../core/auth';
import { FocoDialogoDirective } from '../core/foco-dialogo';
import { FiltrosMermas, Merma, MermasService, TipoMerma } from '../core/mermas';
import { ThemeService } from '../core/theme';

// "AAAA-MM-DD" en hora LOCAL — nunca toISOString(), que corre la fecha un
// día con el offset negativo de México (mismo criterio que reportes.ts/
// asistencias.ts/ventas-especiales.ts).
function formatoFechaLocal(fecha: Date): string {
  const anio = fecha.getFullYear();
  const mes = String(fecha.getMonth() + 1).padStart(2, '0');
  const dia = String(fecha.getDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
}

// Una celda del calendario mensual: puede ser de OTRO mes (relleno, para
// completar la primera/última semana) — mismo criterio que el calendario
// de Horarios en Asistencias.
interface CeldaCalendarioMermas {
  fecha: string; // AAAA-MM-DD
  dia: number;
  delMesVisible: boolean;
}

@Component({
  selector: 'app-mermas',
  standalone: true,
  imports: [CurrencyPipe, DatePipe, FocoDialogoDirective, RouterLink],
  templateUrl: './mermas.html',
  styleUrl: './mermas.css',
})
export class MermasComponent implements OnInit {
  mermas = signal<Merma[]>([]);
  cargando = signal(true);
  error = signal('');

  // Cada tarjeta nace colapsada mostrando solo nombre + cantidad + valor
  // perdido; "Ver más" revela fecha, responsable, folio, motivo y el estado
  // en que estaba la orden al cancelarse (mismo patrón que "Ver más" de
  // Ventas, 2026-10-25 — varias tarjetas pueden estar abiertas a la vez).
  mermasExpandidas = signal<Set<number>>(new Set());

  estaExpandida(mermaId: number): boolean {
    return this.mermasExpandidas().has(mermaId);
  }

  alternarExpansion(mermaId: number): void {
    this.mermasExpandidas.update((set) => {
      const nuevo = new Set(set);
      if (nuevo.has(mermaId)) {
        nuevo.delete(mermaId);
      } else {
        nuevo.add(mermaId);
      }
      return nuevo;
    });
  }

  // ---- Eliminar historial (2026-10-29): solo administrador, irreversible ----
  esAdministrador = computed(() => this.authService.usuarioActual()?.rol === 'administrador');
  mostrarEliminarHistorial = signal(false);
  desdeEliminarHistorial = signal('');
  hastaEliminarHistorial = signal('');
  eliminandoHistorial = signal(false);
  errorEliminarHistorial = signal('');
  resultadoEliminarHistorial = signal<string | null>(null);

  filtroDesde = signal('');
  filtroHasta = signal('');
  filtroTipo = signal<TipoMerma | null>(null);

  hayFiltrosDeFecha = computed(() => !!this.filtroDesde() || !!this.filtroHasta());

  // Totales de lo que está filtrado en pantalla (no de todo el histórico).
  totalMermas = computed(() => this.mermas().length);
  valorTotalPerdido = computed(() =>
    this.mermas().reduce(
      (suma, m) => suma + (m.valor_total != null ? Number(m.valor_total) : 0),
      0,
    ),
  );
  totalProducto = computed(() => this.mermas().filter((m) => m.tipo === 'producto').length);
  totalInsumo = computed(() => this.mermas().filter((m) => m.tipo === 'insumo').length);

  private consulta?: Subscription;

  constructor(
    private mermasService: MermasService,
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
    this.cargarMermas();
  }

  cargarMermas(): void {
    // Si el usuario cambia otro filtro antes de que responda la consulta
    // anterior, se cancela: de lo contrario una respuesta vieja y lenta
    // podría llegar después y pisar el resultado de los filtros actuales.
    this.consulta?.unsubscribe();
    this.cargando.set(true);
    this.error.set('');

    const filtros: FiltrosMermas = {
      desde: this.filtroDesde(),
      hasta: this.filtroHasta(),
      tipo: this.filtroTipo(),
    };

    this.consulta = this.mermasService.listar(filtros).subscribe({
      next: (mermas) => {
        this.mermas.set(mermas);
        this.cargando.set(false);
      },
      error: (error: HttpErrorResponse) => {
        this.error.set(
          error.status === 0
            ? 'No se pudo conectar con el servidor. Verifica tu conexión a Internet.'
            : error.error?.error || 'No se pudieron cargar las mermas.',
        );
        this.cargando.set(false);
      },
    });
  }

  cambiarDesde(valor: string): void {
    this.filtroDesde.set(valor);
    this.cargarMermas();
  }

  cambiarHasta(valor: string): void {
    this.filtroHasta.set(valor);
    this.cargarMermas();
  }

  cambiarTipo(valor: string): void {
    this.filtroTipo.set(valor === '' ? null : (valor as TipoMerma));
    this.cargarMermas();
  }

  limpiarFiltros(): void {
    this.filtroDesde.set('');
    this.filtroHasta.set('');
    this.filtroTipo.set(null);
    this.cargarMermas();
  }

  volverAlDashboard(): void {
    this.router.navigate(['/dashboard']);
  }

  // =====================================================================
  // CALENDARIO (2026-12-29): qué días tuvieron merma, de un vistazo — se
  // arma con los mismos datos ya cargados en mermas() (respeta cualquier
  // filtro de fecha/tipo activo arriba), nunca con una consulta aparte.
  // Tocar un día filtra la lista de abajo a solo ese día.
  // =====================================================================
  vista = signal<'lista' | 'calendario'>('lista');
  mesVisible = signal(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  diaSeleccionado = signal<string | null>(null);

  cambiarVista(v: 'lista' | 'calendario'): void {
    this.vista.set(v);
    this.diaSeleccionado.set(null);
  }

  // fecha llega del servidor como timestamp UTC real (ver utils/fecha.js del
  // backend) — new Date(...) + getFullYear/Month/Date ya la convierte a la
  // hora LOCAL del navegador, igual que el resto de calendarios del proyecto.
  mermasPorDia = computed<Map<string, Merma[]>>(() => {
    const mapa = new Map<string, Merma[]>();
    for (const m of this.mermas()) {
      const dia = formatoFechaLocal(new Date(m.fecha));
      const lista = mapa.get(dia) ?? [];
      lista.push(m);
      mapa.set(dia, lista);
    }
    return mapa;
  });

  tituloMesVisible = computed(() =>
    this.mesVisible().toLocaleDateString('es-MX', { month: 'long', year: 'numeric' }),
  );

  // Semanas completas (domingo a sábado) del mes visible, con relleno del
  // mes anterior/siguiente para completar la primera y la última — mismo
  // criterio que el calendario de Horarios en Asistencias.
  semanasCalendario = computed<CeldaCalendarioMermas[][]>(() => {
    const base = this.mesVisible();
    const anio = base.getFullYear();
    const mes = base.getMonth();
    const primerDia = new Date(anio, mes, 1);
    const ultimoDia = new Date(anio, mes + 1, 0);

    const celdas: CeldaCalendarioMermas[] = [];
    const inicio = new Date(primerDia);
    inicio.setDate(inicio.getDate() - inicio.getDay());
    const fin = new Date(ultimoDia);
    fin.setDate(fin.getDate() + (6 - fin.getDay()));

    for (const cursor = new Date(inicio); cursor <= fin; cursor.setDate(cursor.getDate() + 1)) {
      celdas.push({
        fecha: formatoFechaLocal(cursor),
        dia: cursor.getDate(),
        delMesVisible: cursor.getMonth() === mes,
      });
    }

    const semanas: CeldaCalendarioMermas[][] = [];
    for (let i = 0; i < celdas.length; i += 7) {
      semanas.push(celdas.slice(i, i + 7));
    }
    return semanas;
  });

  mermasDelDiaSeleccionado = computed<Merma[]>(() => {
    const dia = this.diaSeleccionado();
    if (!dia) return [];
    return this.mermasPorDia().get(dia) ?? [];
  });

  mesAnterior(): void {
    const m = this.mesVisible();
    this.mesVisible.set(new Date(m.getFullYear(), m.getMonth() - 1, 1));
  }

  mesSiguiente(): void {
    const m = this.mesVisible();
    this.mesVisible.set(new Date(m.getFullYear(), m.getMonth() + 1, 1));
  }

  seleccionarDia(celda: CeldaCalendarioMermas): void {
    if (!this.mermasPorDia().has(celda.fecha)) return;
    this.diaSeleccionado.set(this.diaSeleccionado() === celda.fecha ? null : celda.fecha);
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
    this.mermasService
      .eliminarHistorial(this.desdeEliminarHistorial(), this.hastaEliminarHistorial())
      .subscribe({
        next: (respuesta) => {
          this.eliminandoHistorial.set(false);
          this.resultadoEliminarHistorial.set(
            `Se eliminaron ${respuesta.eliminados} merma(s) del rango indicado.`,
          );
          this.cargarMermas();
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
