import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateBusinessDto } from './dto/create-business.dto';

@Injectable()
export class BusinessesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(createBusinessDto: CreateBusinessDto) {
    try {
      const business = await this.prisma.business.create({
        data: {
          name: createBusinessDto.name,
          email: createBusinessDto.email,
          phone: createBusinessDto.phone,
          taxIdentificationNumber:
            createBusinessDto.taxIdentificationNumber,
          defaultCurrency: createBusinessDto.defaultCurrency ?? 'NGN',
        },
      });

      return {
        message: 'Business created successfully',
        data: business,
      };
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A business with this email or tax identification number already exists',
        );
      }

      throw error;
    }
  }
}