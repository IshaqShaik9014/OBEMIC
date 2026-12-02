import { FacultyWorkbookReader } from './FacultyWorkbookReader';
import { FacultyImportValidator, FacultyImportPayload } from './FacultyImportValidator';
import prisma from '../../../../database';
import { ImportStatus } from '@prisma/client';
import bcrypt from 'bcrypt';
import { ImportLifecycleService } from '../ImportLifecycleService';
import { buildStandardStaffPassword } from '../../../../config/branch-codes';

export class BatchNotFoundError extends Error {}
export class BatchAlreadyConfirmedError extends Error {}
export class BatchExpiredError extends Error {}
export class BatchInvalidStateError extends Error {}
export class StaleDataError extends Error {}

export type ExistingStaffResolution = 'REPLACE' | 'KEEP';

export interface ConfirmOptions {
  injectFailure?: boolean; // For transaction rollback tests
  validEmployeeIds?: string[];
  excludedEmployeeIds?: string[];
  existingResolution?: ExistingStaffResolution;
  resolutionsByEmployeeId?: Record<string, ExistingStaffResolution>;
}

export class FacultyImportService {
  private reader = new FacultyWorkbookReader();
  private validator = new FacultyImportValidator();
  private lifecycle = new ImportLifecycleService();

  public async preview(filePath: string, adminUserId: string) {
    const rawRecords = await this.reader.parse(filePath);
    const payload = await this.validator.validate(rawRecords);

    // 30 minutes expiry
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + 30);

    const batch = await prisma.importBatch.create({
      data: {
        importType: 'FACULTY_IMPORT',
        status: ImportStatus.PREVIEWED,
        importedBy: adminUserId,
        details: JSON.stringify(payload),
        expiresAt
      }
    });

    return {
      batchId: batch.id,
      ...payload,
      expiresAt
    };
  }

  public async confirm(batchId: string, adminUserId: string, options?: ConfirmOptions) {
    try {
      // Pre-load batch and compute password hashes OUTSIDE the DB transaction lock
      const initialBatch = await prisma.importBatch.findUnique({ where: { id: batchId } });
      if (!initialBatch) throw new BatchNotFoundError();
      if (initialBatch.status === ImportStatus.CONFIRMED) throw new BatchAlreadyConfirmedError();
      if (initialBatch.status === ImportStatus.EXPIRED) throw new BatchExpiredError();
      if (initialBatch.status !== ImportStatus.PREVIEWED) throw new BatchInvalidStateError();
      if (new Date() >= initialBatch.expiresAt) throw new BatchExpiredError();

      const prePayload: FacultyImportPayload = JSON.parse(initialBatch.details || '{}');
      let targetRecords = prePayload.validRecords || [];
      if (options?.validEmployeeIds && Array.isArray(options.validEmployeeIds)) {
        targetRecords = targetRecords.filter(r => options.validEmployeeIds!.includes(r.employeeId));
      } else if (options?.excludedEmployeeIds && Array.isArray(options.excludedEmployeeIds)) {
        targetRecords = targetRecords.filter(r => !options.excludedEmployeeIds!.includes(r.employeeId));
      }

      const preUsers = await prisma.user.findMany({
        select: { id: true, employeeId: true, email: true }
      });
      const preByEmpId = new Map<string, any>();
      const preByEmail = new Map<string, any>();
      for (const u of preUsers) {
        if (u.employeeId) preByEmpId.set(u.employeeId.trim().toUpperCase(), u);
        if (u.email) preByEmail.set(u.email.trim().toLowerCase(), u);
      }

      const recordsToHash: { record: any; standardPassword: string }[] = [];
      for (const record of targetRecords) {
        const empKey = (record.employeeId || '').trim().toUpperCase();
        const emailKey = (record.email || `${record.employeeId}@mictech.ac.in`).toLowerCase().trim();
        const existingUser = preByEmpId.get(empKey) || preByEmail.get(emailKey);
        const resolution: ExistingStaffResolution =
          options?.resolutionsByEmployeeId?.[record.employeeId] ||
          options?.existingResolution ||
          'KEEP';

        if (!existingUser || resolution === 'REPLACE') {
          const standardPassword = buildStandardStaffPassword(
            record.canonicalDepartmentCode || record.department,
            record.employeeId
          );
          recordsToHash.push({ record, standardPassword });
        }
      }

      const hashByEmpId = new Map<string, string>();
      const HASH_BATCH_SIZE = 25;
      for (let i = 0; i < recordsToHash.length; i += HASH_BATCH_SIZE) {
        const chunk = recordsToHash.slice(i, i + HASH_BATCH_SIZE);
        const hashes = await Promise.all(chunk.map(item => bcrypt.hash(item.standardPassword, 10)));
        chunk.forEach((item, idx) => {
          hashByEmpId.set(item.record.employeeId, hashes[idx]);
        });
      }

      return await prisma.$transaction(async (tx) => {
        // 1. Lock on ImportBatch
        const batchList = await tx.$queryRaw<any[]>`SELECT * FROM "ImportBatch" WHERE id = ${batchId} FOR UPDATE NOWAIT`;
        
        if (batchList.length === 0) throw new BatchNotFoundError();
        const batch = batchList[0];
        
        if (batch.status === ImportStatus.CONFIRMED) throw new BatchAlreadyConfirmedError();
        if (batch.status === ImportStatus.EXPIRED) throw new BatchExpiredError();
        if (batch.status !== ImportStatus.PREVIEWED) throw new BatchInvalidStateError();
        if (new Date() >= batch.expiresAt) throw new BatchExpiredError();

        // 2. Mark CONFIRMING
        await tx.importBatch.update({ 
          where: { id: batchId }, 
          data: { status: ImportStatus.CONFIRMING } 
        });

        const payload: FacultyImportPayload = JSON.parse(batch.details || '{}');
        
        // Filter out excluded records if specified
        if (options?.validEmployeeIds && Array.isArray(options.validEmployeeIds)) {
          payload.validRecords = payload.validRecords.filter(r => options.validEmployeeIds!.includes(r.employeeId));
        } else if (options?.excludedEmployeeIds && Array.isArray(options.excludedEmployeeIds)) {
          payload.validRecords = payload.validRecords.filter(r => !options.excludedEmployeeIds!.includes(r.employeeId));
        }

        // 3. Roles lookup map & batch existing user lookup
        const roles = await tx.role.findMany();
        const roleMap = new Map<string, string>();
        roles.forEach(r => roleMap.set(r.roleName, r.id));
        const defaultFacultyRoleId = roleMap.get('FACULTY') || roles[0]?.id;

        const allUsers = await tx.user.findMany({
          include: { facultyProfile: true }
        });
        const userByEmpId = new Map<string, any>();
        const userByEmail = new Map<string, any>();
        for (const u of allUsers) {
          if (u.employeeId) userByEmpId.set(u.employeeId.trim().toUpperCase(), u);
          if (u.email) userByEmail.set(u.email.trim().toLowerCase(), u);
        }

        let processed = 0;
        let created = 0;
        let replaced = 0;
        let kept = 0;

        for (const record of payload.validRecords) {
          const targetRoleId = (record.roleName && roleMap.get(record.roleName)) || defaultFacultyRoleId;
          const userEmail = (record.email || `${record.employeeId}@mictech.ac.in`).toLowerCase().trim();
          const empKey = (record.employeeId || '').trim().toUpperCase();

          const byEmp = userByEmpId.get(empKey);
          const byEmail = userByEmail.get(userEmail);
          const existingUser = byEmp || byEmail;

          if (existingUser) {
            const resolution: ExistingStaffResolution =
              options?.resolutionsByEmployeeId?.[record.employeeId] ||
              options?.existingResolution ||
              'KEEP';

            if (resolution === 'REPLACE') {
              let newPasswordHash = hashByEmpId.get(record.employeeId);
              if (!newPasswordHash) {
                const standardPassword = buildStandardStaffPassword(
                  record.canonicalDepartmentCode || record.department,
                  record.employeeId
                );
                newPasswordHash = await bcrypt.hash(standardPassword, 10);
              }

              // Avoid unique constraint collision if another user already owns the email or employeeId
              const canUpdateEmail = !byEmail || byEmail.id === existingUser.id;
              const canUpdateEmpId = !byEmp || byEmp.id === existingUser.id;

              await tx.user.update({
                where: { id: existingUser.id },
                data: {
                  name: record.facultyName || record.name || existingUser.name,
                  ...(canUpdateEmpId ? { employeeId: record.employeeId } : {}),
                  ...(canUpdateEmail ? { email: userEmail } : {}),
                  departmentId: record.departmentId || existingUser.departmentId,
                  roleId: targetRoleId,
                  passwordHash: newPasswordHash,
                  mustChangePassword: true,
                  status: 'ACTIVE',
                  isDeleted: false
                }
              });

              if (!existingUser.facultyProfile) {
                await tx.facultyProfile.create({
                  data: { userId: existingUser.id }
                });
              }

              replaced++;
              processed++;
            } else {
              // Keep Existing: preserve existing user profile and existing password untouched
              kept++;
            }
          } else {
            // Create brand new user with Branch@StaffId standard password
            let passwordHash = hashByEmpId.get(record.employeeId);
            if (!passwordHash) {
              const standardPassword = buildStandardStaffPassword(
                record.canonicalDepartmentCode || record.department,
                record.employeeId
              );
              passwordHash = await bcrypt.hash(standardPassword, 10);
            }

            const newUser = await tx.user.create({
              data: {
                employeeId: record.employeeId,
                name: record.facultyName || record.name,
                email: userEmail,
                passwordHash,
                departmentId: record.departmentId!,
                roleId: targetRoleId,
                status: 'ACTIVE',
                mustChangePassword: true
              }
            });

            // Create Faculty Profile
            await tx.facultyProfile.create({
              data: { userId: newUser.id }
            });

            userByEmpId.set(empKey, newUser);
            userByEmail.set(userEmail, newUser);
            created++;
            processed++;
          }

          if (options?.injectFailure) {
            throw new Error('Injected failure during business write');
          }
        }

        // 4. Audit Log
        await tx.auditLog.create({
          data: {
            userId: adminUserId,
            action: 'CONFIRM_FACULTY_IMPORT',
            entity: 'ImportBatch',
            entityId: batchId
          }
        });
        
        // 5. Final State
        await tx.importBatch.update({ 
          where: { id: batchId }, 
          data: { status: ImportStatus.CONFIRMED } 
        });

        return {
          success: true,
          processed,
          created,
          replaced,
          kept,
          message: `Onboarding complete: ${created} created, ${replaced} replaced (password reset to Branch@StaffId), ${kept} kept existing.`
        };
      }, { maxWait: 15000, timeout: 120000 });
    } catch (error) {
      if (error instanceof StaleDataError) {
        await this.lifecycle.safelyMarkTerminal(batchId, ImportStatus.STALE);
      } else if (error instanceof BatchExpiredError) {
        await this.lifecycle.safelyMarkTerminal(batchId, ImportStatus.EXPIRED);
      } else if (error instanceof BatchNotFoundError || error instanceof BatchAlreadyConfirmedError || error instanceof BatchInvalidStateError) {
        // State is already terminal
      } else {
        await this.lifecycle.safelyMarkTerminal(batchId, ImportStatus.FAILED);
      }
      throw error;
    }
  }
}
