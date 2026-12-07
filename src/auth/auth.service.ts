import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { compare, hash } from 'bcryptjs';
import { sign } from 'jsonwebtoken';

import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './auth.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  private token(user: { id: string; businessId: string }) {
    return sign(
      { sub: user.id, businessId: user.businessId },
      this.config.getOrThrow<string>('JWT_SECRET'),
      { expiresIn: '7d' },
    );
  }

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();

    const business = await this.prisma.business.findUnique({
      where: { id: dto.businessId },
    });
    if (!business) throw new BadRequestException('Unknown business');

    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new ConflictException('Email already registered');

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash: await hash(dto.password, 10),
        businessId: business.id,
      },
    });

    return {
      token: this.token(user),
      user: { id: user.id, email: user.email, businessId: user.businessId },
    };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase() },
    });
    if (!user || !(await compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException('Invalid email or password');
    }

    return {
      token: this.token(user),
      user: { id: user.id, email: user.email, businessId: user.businessId },
    };
  }
}