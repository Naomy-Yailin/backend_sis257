import {
  Injectable,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, DataSource } from 'typeorm';
import { Venta } from './entities/venta.entity';
import { DetalleVenta } from './entities/detalle_venta.entity';
import { CreateVentaDto } from './dto/create-venta.dto';
import { Sabor } from 'src/sabores/entities/sabor.entity';
import { Presentacion } from 'src/presentaciones/entities/presentacion.entity';
import { Tamaño } from 'src/tamaños/entities/tamaño.entity';
import { Usuario } from 'src/usuarios/entities/usuario.entity';
import { Cliente } from 'src/clientes/entities/cliente.entity';

@Injectable()
export class VentasService {
  constructor(
    @InjectRepository(Venta)
    private ventaRepository: Repository<Venta>,
    @InjectRepository(DetalleVenta)
    private detalleVentaRepository: Repository<DetalleVenta>,
    @InjectRepository(Sabor)
    private saborRepository: Repository<Sabor>,
    @InjectRepository(Presentacion)
    private presentacionRepository: Repository<Presentacion>,
    @InjectRepository(Tamaño)
    private tamañoRepository: Repository<Tamaño>,
    @InjectRepository(Usuario)
    private usuarioRepository: Repository<Usuario>,
    @InjectRepository(Cliente)
    private clienteRepository: Repository<Cliente>,
    private dataSource: DataSource,
  ) {}

  async obtenerVentas(): Promise<Venta[]> {
    const ventas = await this.ventaRepository
      .createQueryBuilder('venta')
      .leftJoinAndSelect('venta.usuario', 'usuario')
      .leftJoinAndSelect('venta.cliente', 'cliente')
      .leftJoinAndSelect('venta.ventadetalles', 'detalle')
      .leftJoinAndSelect('detalle.sabor', 'sabor')
      .leftJoinAndSelect('detalle.presentacion', 'presentacion')
      .leftJoinAndSelect('detalle.tamaño', 'tamaño')
      .getMany();
    return ventas;
  }

  async obtenerVentaPorId(id: number): Promise<Venta> {
    const venta = await this.ventaRepository
      .createQueryBuilder('venta')
      .leftJoinAndSelect('venta.usuario', 'usuario')
      .leftJoinAndSelect('venta.cliente', 'cliente')
      .leftJoinAndSelect('venta.ventadetalles', 'detalle')
      .leftJoinAndSelect('detalle.sabor', 'sabor')
      .leftJoinAndSelect('detalle.presentacion', 'presentacion')
      .leftJoinAndSelect('detalle.tamaño', 'tamaño')
      .where('venta.id = :id', { id })
      .getOne();

    if (!venta) {
      throw new NotFoundException(`La venta con ID ${id} no fue encontrada`);
    }

    return venta;
  }

  async obtenerVentaDetalles(id: number): Promise<DetalleVenta[]> {
    // Buscar directamente en el repositorio de detalles, uniendo las relaciones
    const detalles = await this.detalleVentaRepository.find({
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      where: { venta: { id } as any },
      relations: ['sabor', 'presentacion', 'tamaño'],
    });

    if (!detalles || detalles.length === 0) {
      // Comprobar si la venta existe para devolver 404 más claro
      const ventaExistente = await this.ventaRepository.findOne({
        where: { id },
      });
      if (!ventaExistente) {
        throw new NotFoundException(`La venta con ID ${id} no fue encontrada`);
      }
      throw new NotFoundException(
        `No se encontraron detalles para la venta con ID ${id}`,
      );
    }

    return detalles;
  }

  async crearVenta(createVentaDto: CreateVentaDto): Promise<Venta> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const usuario = await this.usuarioRepository.findOne({
        where: { id: createVentaDto.idUsuario },
      });
      if (!usuario) {
        throw new NotFoundException(
          `Usuario con ID ${createVentaDto.idUsuario} no encontrado`,
        );
      }

      // Validar montoPagado en el DTO
      if (
        typeof createVentaDto.montoPagado !== 'number' ||
        isNaN(createVentaDto.montoPagado) ||
        createVentaDto.montoPagado < 0
      ) {
        throw new BadRequestException(
          'El monto pagado debe ser un número positivo',
        );
      }

      const nuevaVenta = this.ventaRepository.create({
        metodoPago: createVentaDto.metodoPago || 'efectivo',
        totalVenta: 0,
        estado: 'realizada',
        montoPagado: 0, // Se actualizará después de calcular el total
      });

      nuevaVenta.usuario = usuario;

      if (createVentaDto.idCliente) {
        const cliente = await this.clienteRepository.findOne({
          // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
          where: { id: createVentaDto.idCliente },
        });
        if (!cliente) {
          throw new NotFoundException(
            `Cliente con ID ${createVentaDto.idCliente} no encontrado`,
          );
        }
        nuevaVenta.cliente = cliente;
      }
      const ventaGuardada = await queryRunner.manager.save(nuevaVenta);

      let totalVenta = 0;

      if (!createVentaDto.detalles || !createVentaDto.detalles.length) {
        throw new BadRequestException(
          'La venta debe contener al menos un detalle',
        );
      }

      for (const detalle of createVentaDto.detalles) {
        // Buscar sabor
        const sabor = await this.saborRepository.findOne({
          where: { id: detalle.idSabor },
        });
        if (!sabor) {
          throw new NotFoundException(
            `Sabor con ID ${detalle.idSabor} no encontrado`,
          );
        }

        // Buscar presentación
        const presentacion = await this.presentacionRepository.findOne({
          where: { id: detalle.idPresentacion },
        });
        if (!presentacion) {
          throw new NotFoundException(
            `Presentación con ID ${detalle.idPresentacion} no encontrada`,
          );
        }

        // Buscar tamaño
        const tamaño = await this.tamañoRepository.findOne({
          where: { id: detalle.idTamaño },
        });
        if (!tamaño) {
          throw new NotFoundException(
            `Tamaño con ID ${detalle.idTamaño} no encontrado`,
          );
        }

        const cantidadNum = Number(detalle.cantidad);
        if (isNaN(cantidadNum) || cantidadNum <= 0) {
          throw new BadRequestException(
            `La cantidad debe ser un número positivo`,
          );
        }

        // Calcular precios
        const precioSabor = Number(sabor.precio);
        const precioPresentacion = Number(presentacion.precio);
        const precioTamaño = Number(tamaño.precio);
        const precioUnitario = precioSabor + precioPresentacion + precioTamaño;
        const subtotal = precioUnitario * cantidadNum;

        const nuevoDetalle = this.detalleVentaRepository.create({
          cantidad: cantidadNum,
          precioSabor: precioSabor,
          precioPresentacion: precioPresentacion,
          precioTamaño: precioTamaño,
          precioUnitario: precioUnitario,
          subtotal: subtotal,
          venta: ventaGuardada,
          sabor: sabor,
          presentacion: presentacion,
          tamaño: tamaño,
        });

        await queryRunner.manager.save(nuevoDetalle);

        totalVenta += subtotal;
      }

      const montoPagado = Number(createVentaDto.montoPagado);
      if (montoPagado < totalVenta) {
        throw new BadRequestException(
          `El monto pagado (${montoPagado}) es menor al total de la venta (${totalVenta})`,
        );
      }

      ventaGuardada.totalVenta = totalVenta;
      ventaGuardada.montoPagado = montoPagado;
      await queryRunner.manager.save(ventaGuardada);
      await queryRunner.commitTransaction();

      return this.obtenerVentaPorId(ventaGuardada.id);
    } catch (error) {
      await queryRunner.rollbackTransaction();

      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      const errorMessage =
        error instanceof Error ? error.message : 'Error desconocido';
      throw new InternalServerErrorException(
        'Error al procesar la venta: ' + errorMessage,
      );
    } finally {
      await queryRunner.release();
    }
  }

  async eliminarVenta(id: number): Promise<{
    mensaje: string;
    ventaEliminada: Venta;
  }> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      const venta = await this.ventaRepository.findOne({
        where: { id },
        relations: ['ventadetalles', 'usuario'],
      });

      if (!venta) {
        throw new NotFoundException(`La venta con ID ${id} no fue encontrada`);
      }

      let detallesEliminados = 0;
      if (venta.ventadetalles && venta.ventadetalles.length > 0) {
        for (const detalle of venta.ventadetalles) {
          // softRemove espera la(s) instancia(s) de entidad
          await queryRunner.manager.softRemove(detalle);
          detallesEliminados++;
        }
      }

      // Soft-remove la venta
      await queryRunner.manager.softRemove(Venta, venta);
      await queryRunner.commitTransaction();

      return {
        mensaje: `Venta con ID ${id} eliminada exitosamente. Detalles eliminados: ${detallesEliminados}`,
        ventaEliminada: venta,
      };
    } catch (error) {
      await queryRunner.rollbackTransaction();

      if (error instanceof NotFoundException) {
        throw error;
      }
      const errorMessage =
        error instanceof Error ? error.message : 'Error desconocido';
      throw new InternalServerErrorException(
        'Error al eliminar la venta: ' + errorMessage,
      );
    } finally {
      await queryRunner.release();
    }
  }
}
