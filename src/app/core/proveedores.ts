// =============================================================================
// core/proveedores.ts — SERVICIO DE PROVEEDORES
// =============================================================================
// Habla con /api/proveedores. Lo usa la pantalla "Inventario" para el
// selector de proveedor en el formulario de insumos.
// =============================================================================
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface Proveedor {
  id: number;
  nombre: string;
  contacto: string | null;
  telefono: string | null;
  // "Eliminar sin bloquear por historial" (2026-12-29): se desactiva en vez
  // de borrarse si ya está ligado a insumos/compras/gastos.
  activo: boolean;
}

export interface NuevoProveedor {
  nombre: string;
  contacto?: string;
  telefono?: string;
}

@Injectable({ providedIn: 'root' })
export class ProveedoresService {
  private readonly apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  // GET /api/proveedores?todos=1 — solo activos por default; todos=true
  // también trae los desactivados (para la pantalla de gestión).
  listar(todos = false): Observable<Proveedor[]> {
    return this.http.get<Proveedor[]>(`${this.apiUrl}/proveedores`, {
      params: todos ? { todos: '1' } : {},
    });
  }

  // POST /api/proveedores
  crear(datos: NuevoProveedor): Observable<Proveedor> {
    return this.http.post<Proveedor>(`${this.apiUrl}/proveedores`, datos);
  }

  // PATCH /api/proveedores/:id — corrige nombre, contacto o teléfono.
  editar(id: number, datos: Partial<NuevoProveedor>): Observable<Proveedor> {
    return this.http.patch<Proveedor>(`${this.apiUrl}/proveedores/${id}`, datos);
  }

  // DELETE /api/proveedores/:id — elimina si nunca se usó; si ya tiene
  // historial ligado (insumos, compras, gastos) se DESACTIVA en su lugar
  // (2026-12-29) — `eliminado`/`desactivado` dicen cuál pasó.
  eliminar(
    id: number,
  ): Observable<{ id: number; eliminado?: boolean; desactivado?: boolean; mensaje?: string }> {
    return this.http.delete<{
      id: number;
      eliminado?: boolean;
      desactivado?: boolean;
      mensaje?: string;
    }>(`${this.apiUrl}/proveedores/${id}`);
  }

  // PATCH /api/proveedores/:id/activo — activar/desactivar (2026-12-29).
  activar(id: number, activo: boolean): Observable<Proveedor> {
    return this.http.patch<Proveedor>(`${this.apiUrl}/proveedores/${id}/activo`, { activo });
  }
}
