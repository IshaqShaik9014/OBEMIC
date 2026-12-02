import prisma from '../database';
import { User, UserStatus } from '@prisma/client';

export class UserRepository {
  async findByEmail(email: string) {
    const cleanEmail = email.trim();
    return prisma.user.findFirst({
      where: {
        email: { equals: cleanEmail, mode: 'insensitive' },
        isDeleted: false
      },
      include: { role: true, department: true }
    });
  }

  async findById(id: string) {
    return prisma.user.findUnique({
      where: { id, isDeleted: false },
      include: { role: true, department: true }
    });
  }

  async findByEmployeeId(employeeId: string) {
    const cleanId = employeeId.trim();
    return prisma.user.findFirst({
      where: {
        employeeId: { equals: cleanId, mode: 'insensitive' },
        isDeleted: false
      },
      include: { role: true, department: true }
    });
  }

  async updatePassword(id: string, passwordHash: string): Promise<User> {
    return prisma.user.update({
      where: { id },
      data: { 
        passwordHash,
        mustChangePassword: false,
        passwordChangedAt: new Date()
      }
    });
  }

  async updateLastLogin(id: string): Promise<void> {
    await prisma.user.update({
      where: { id },
      data: { lastLoginAt: new Date() }
    });
  }
}
