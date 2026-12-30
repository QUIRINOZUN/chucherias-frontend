// =============================================================================
// core/insumos.ts — SERVICIO DE INVENTARIO
// =============================================================================
// Habla con /api/insumos. Solo lo usa la pantalla "Inventario"
// (administrador/encargado, igual que el servidor lo restringe).
//
// La existencia de cada insumo NO se guarda como número: la calcula el
// servidor sumando movimientos_inventario (entrada + ajuste − salida −
// merma) cada vez que se pide la lista.
// =============================================================================
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

// Una categoría de insumo (dominio de inventario — distinto de `categorias`,
// que es el catálogo de categorías del MENÚ). Agrupa la pantalla de
// Inventario: proteínas, lácteos, salsas, etc.
export interface CategoriaInsumo {
  id: number;
  nombre: string;
}

// Un insumo con su existencia ya calculada por el servidor.
export interface Insumo {
  id: number;
  nombre: string;
  unidad_medida: string;
  cantidad_minima: number;
  proveedor_id: number | null;
  proveedor: string | null;
  categoria_id: number | null;
  categoria: string | null;
  existencia: number;
  // true si existencia <= cantidad_minima: necesita reabastecerse.
  alerta: boolean;
  // RF-16 (2026-10-13): cargo fijo cuando este insumo se elige como una
  // opción con costo en el POS (ej. "cacahuate diferente" +$5). null = sin
  // cargo (la gran mayoría de los insumos).
  costo_extra: number | null;
  // Costeo y rentabilidad (2026-10-27): costo de UNA unidad de este insumo
  // (en su propia unidad_medida) — null = todavía sin capturar. Alimenta el
  // costo/margen de cada receta en Recetario y la pestaña Rentabilidad de
  // Reportes.
  costo_unitario: number | null;
  // 2026-11-01: true si el insumo ya tiene algún movimiento de inventario O
  // alguna receta que lo use. Se usa para avisar antes de cambiar su
  // unidad_medida — cambiarla reinterpreta en silencio toda cantidad ya
  // guardada (movimientos y recetas asumen que esa columna nunca cambia).
  en_uso: boolean;
  // "Eliminar sin bloquear por historial" (2026-12-29): un insumo con
  // historial real (mermas, ventas) no se puede borrar de verdad — se
  // desactiva en su lugar en vez de quedar bloqueado sin alternativa. La
  // lista sigue mostrando TODOS los insumos (mismo criterio que Usuarios).
  activo: boolean;
}

// Datos para crear/editar un insumo.
export interface DatosInsumo {
  nombre: string;
  unidad_medida: string;
  cantidad_minima: number;
  proveedor_id: number | null;
  categoria_id: number | null;
  costo_extra: number | null;
  costo_unitario: number | null;
}

// Un insumo con cargo extra activo — lo que consulta el POS (ver
// GET /api/insumos/costos-extra, abierto a cualquier rol con sesión).
export interface CostoExtraInsumo {
  nombre: string;
  costo_extra: string; // NUMERIC llega como texto
}

// Un renglón del historial de movimientos de un insumo.
export interface MovimientoInventario {
  id: number;
  tipo: 'entrada' | 'salida' | 'ajuste' | 'merma';
  cantidad: string; // NUMERIC llega como texto
  fecha: string;
  motivo: string | null;
  responsable: string;
  // Solo en la respuesta de registrarEntrada() cuando se capturó un costo
  // (2026-10-31) — no viene en el historial de GET /:id/movimientos.
  costo_unitario?: number | null;
}

// Un renglón del historial de compras de un insumo (2026-10-31): "cuánto
// pagué cada vez que compré esto" — distinto del historial de movimientos
// (ese es de EXISTENCIA; este es de COSTO).
export interface CompraInsumo {
  id: number;
  costo_unitario: string; // NUMERIC llega como texto
  cantidad: string | null;
  fecha: string;
  nota: string | null;
  proveedor_id: number | null;
  proveedor_nombre: string | null;
  registrado_por: number;
  registrado_por_nombre: string;
}

@Injectable({ providedIn: 'root' })
export class InsumosService {
  private readonly apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  // GET /api/insumos
  listar(): Observable<Insumo[]> {
    return this.http.get<Insumo[]>(`${this.apiUrl}/insumos`);
  }

  // GET /api/insumos/categorias — para agrupar la lista y el selector del formulario.
  listarCategorias(): Observable<CategoriaInsumo[]> {
    return this.http.get<CategoriaInsumo[]>(`${this.apiUrl}/insumos/categorias`);
  }

  // GET /api/insumos/costos-extra — RF-16, lo usa el POS (cualquier rol).
  obtenerCostosExtra(): Observable<CostoExtraInsumo[]> {
    return this.http.get<CostoExtraInsumo[]>(`${this.apiUrl}/insumos/costos-extra`);
  }

  // POST /api/insumos/categorias — da de alta una categoría nueva.
  crearCategoria(nombre: string): Observable<CategoriaInsumo> {
    return this.http.post<CategoriaInsumo>(`${this.apiUrl}/insumos/categorias`, { nombre });
  }

  // GET /api/insumos/:id/movimientos
  listarMovimientos(id: number): Observable<MovimientoInventario[]> {
    return this.http.get<MovimientoInventario[]>(`${this.apiUrl}/insumos/${id}/movimientos`);
  }

  // POST /api/insumos
  crear(datos: DatosInsumo): Observable<Insumo> {
    return this.http.post<Insumo>(`${this.apiUrl}/insumos`, datos);
  }

  // PATCH /api/insumos/:id
  editar(id: number, datos: DatosInsumo): Observable<Insumo> {
    return this.http.patch<Insumo>(`${this.apiUrl}/insumos/${id}`, datos);
  }

  // PATCH /api/insumos/:id — edición PARCIAL, solo el costo unitario (para
  // "Captura rápida de costos", 2026-10-30). El servidor ya soporta edición
  // parcial (campos ausentes conservan su valor actual) — no hace falta
  // mandar el resto de DatosInsumo.
  actualizarCostoUnitario(id: number, costoUnitario: number | null): Observable<Insumo> {
    return this.http.patch<Insumo>(`${this.apiUrl}/insumos/${id}`, {
      costo_unitario: costoUnitario,
    });
  }

  // POST /api/insumos/conteo — conteo físico (2026-11-16). aplicar=false solo
  // simula: devuelve las diferencias contra el sistema sin escribir nada.
  contarInventario(
    conteos: { insumo_id: number; cantidad_contada: number }[],
    nota: string,
    aplicar: boolean,
  ): Observable<ResultadoConteo> {
    return this.http.post<ResultadoConteo>(`${this.apiUrl}/insumos/conteo`, {
      conteos,
      nota,
      aplicar,
    });
  }

  // DELETE /api/insumos/:id — elimina un insumo si nunca se usó; 409 si lo
  // usa una receta (hay que quitarlo de ahí primero); si ya tiene historial
  // real (mermas, ventas) se DESACTIVA en su lugar (2026-12-29) en vez de
  // bloquearse sin alternativa — `eliminado`/`desactivado` dicen cuál pasó.
  eliminar(
    id: number,
  ): Observable<{ mensaje?: string; eliminado?: boolean; desactivado?: boolean; id?: number }> {
    return this.http.delete<{
      mensaje?: string;
      eliminado?: boolean;
      desactivado?: boolean;
      id?: number;
    }>(`${this.apiUrl}/insumos/${id}`);
  }

  // PATCH /api/insumos/:id/activo — activar/desactivar (2026-12-29), para
  // reactivar un insumo que el DELETE de arriba desactivó.
  activar(id: number, activo: boolean): Observable<Insumo> {
    return this.http.patch<Insumo>(`${this.apiUrl}/insumos/${id}/activo`, { activo });
  }

  // POST /api/insumos/:id/entrada — registrar mercancía recibida.
  // costoUnitario/proveedorId (2026-10-31, ambos opcionales): cuánto costó
  // ESTA compra — si se captura, actualiza el costo vigente del insumo y
  // queda guardado en su historial de compras (ver obtenerCompras()).
  registrarEntrada(
    id: number,
    cantidad: number,
    motivo: string,
    costoUnitario?: number | null,
    proveedorId?: number | null,
  ): Observable<MovimientoInventario> {
    return this.http.post<MovimientoInventario>(`${this.apiUrl}/insumos/${id}/entrada`, {
      cantidad,
      motivo,
      costo_unitario: costoUnitario || null,
      proveedor_id: proveedorId || null,
    });
  }

  // GET /api/insumos/:id/compras — historial de "cuánto costó cada compra".
  obtenerCompras(id: number): Observable<CompraInsumo[]> {
    return this.http.get<CompraInsumo[]>(`${this.apiUrl}/insumos/${id}/compras`);
  }

  // POST /api/insumos/:id/ajuste — corrección manual (+/-), motivo obligatorio.
  registrarAjuste(id: number, cantidad: number, motivo: string): Observable<MovimientoInventario> {
    return this.http.post<MovimientoInventario>(`${this.apiUrl}/insumos/${id}/ajuste`, {
      cantidad,
      motivo,
    });
  }

  // POST /api/insumos/:id/merma — merma manual (RF-13: se cayó, caducó, etc.,
  // independiente de una venta cancelada). cantidad siempre positiva, motivo
  // obligatorio.
  registrarMerma(id: number, cantidad: number, motivo: string): Observable<MovimientoInventario> {
    return this.http.post<MovimientoInventario>(`${this.apiUrl}/insumos/${id}/merma`, {
      cantidad,
      motivo,
    });
  }

  // DELETE /api/insumos/historial?desde=&hasta= — elimina los movimientos
  // de inventario del rango, irreversible (cambia la existencia calculada
  // de cada insumo). Solo administrador.
  eliminarHistorial(desde: string, hasta: string): Observable<{ eliminados: number }> {
    return this.http.delete<{ eliminados: number }>(`${this.apiUrl}/insumos/historial`, {
      params: { desde, hasta },
    });
  }
}

// Resultado de un conteo físico (ver POST /api/insumos/conteo).
export interface ResultadoConteo {
  aplicado: boolean;
  contados: number;
  sin_diferencia: number;
  diferencias: {
    insumo_id: number;
    nombre: string;
    unidad_medida: string;
    sistema: number;
    contada: number;
    diferencia: number;
  }[];
}
