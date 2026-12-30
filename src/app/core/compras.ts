// =============================================================================
// core/compras.ts — SUGERENCIAS DE COMPRA (2026-11-16, simplificado 2026-12-29)
// =============================================================================
// Habla con /api/compras: qué hay que surtir (insumos bajo su mínimo) y a
// qué proveedor le ha comprado cada insumo y a cuánto. Solo administrador/
// encargado. Ver routes/compras.js — el módulo de "Compras" como pantalla
// aparte se eliminó (ver Inventario → "Comprar"), pero el backend conserva
// también las rutas de órdenes de compra (listar/crear/recibir) por si se
// retoman más adelante; este servicio solo expone lo que la UI usa hoy.
// =============================================================================
import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../environments/environment';

export interface SugerenciaCompra {
  insumo_id: number;
  nombre: string;
  unidad_medida: string;
  existencia: number;
  cantidad_minima: number;
  en_pedido: number;
  cantidad_sugerida: number;
  costo_unitario: number | null;
  proveedor_id: number | null;
  proveedor: string | null;
}

export interface PrecioProveedor {
  proveedor_id: number | null;
  proveedor: string;
  compras: number;
  costo_minimo: number;
  ultimo_costo: number;
  ultima_fecha: string;
}

@Injectable({ providedIn: 'root' })
export class ComprasService {
  private readonly apiUrl = environment.apiUrl;

  constructor(private http: HttpClient) {}

  sugerencias(): Observable<SugerenciaCompra[]> {
    return this.http.get<SugerenciaCompra[]>(`${this.apiUrl}/compras/sugerencias`);
  }

  precios(insumoId: number): Observable<PrecioProveedor[]> {
    return this.http.get<PrecioProveedor[]>(`${this.apiUrl}/compras/precios/${insumoId}`);
  }
}
