import prisma from '../../database';
import * as fs from 'fs/promises';
import * as path from 'path';
import { ScriptStorageService, FileTreeNode } from './script.storage.service';
import { ScriptAssignmentStatus } from '@prisma/client';
import { SubjectCodeParser } from '../academic/SubjectCodeParser';
import { isBedDepartment } from '../../config/branch-codes';
import { logger } from '../../logs/logger';

export interface CreateBundleDTO {
  bundleName: string;
  academicYearId: string;
  regulationId?: string;
  departmentId: string;
  yearLevel: string;
  semesterLevel: string;
  month: string;
  subjectId?: string;
  assignedCoordinatorId?: string;
  uploadedById: string;
}

export interface UploadedFileInfo {
  fileName: string;
  relativePath: string;
  tempFilePath: string;
  fileSize: number;
  mimeType: string;
}

export class ScriptService {
  private storageService = new ScriptStorageService();

  /**
   * Retrieves academic metadata for filter dropdowns
   */
  public async getMetadataOptions() {
    const [academicYears, regulations, departments] = await Promise.all([
      prisma.academicYear.findMany({ orderBy: { year: 'desc' } }),
      prisma.regulation.findMany({ orderBy: { name: 'asc' } }),
      prisma.department.findMany({ orderBy: { departmentName: 'asc' } })
    ]);

    const yearLevels = ['I', 'II', 'III', 'IV'];
    const semesterLevels = ['1-1', '1-2', '2-1', '2-2', '3-1', '3-2', '4-1', '4-2'];
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];

    return {
      academicYears,
      regulations,
      departments,
      yearLevels,
      semesterLevels,
      months
    };
  }

  /**
   * Retrieves subjects matching selected filter criteria
   */
  public async getFilteredSubjects(filters: {
    departmentId?: string;
    regulationId?: string;
    semesterLevel?: string;
  }) {
    const where: any = { isDeleted: false };
    if (filters.departmentId) where.departmentId = filters.departmentId;
    if (filters.regulationId) where.regulationId = filters.regulationId;
    if (filters.semesterLevel) where.semesterLevel = filters.semesterLevel;

    return prisma.subject.findMany({
      where,
      include: {
        department: true,
        regulation: true,
        assignments: {
          where: { status: 'ACTIVE' },
          include: {
            faculty: {
              select: { id: true, name: true, email: true, employeeId: true }
            }
          }
        },
        _count: {
          select: { scriptBundles: { where: { isDeleted: false } } }
        }
      },
      orderBy: { subjectCode: 'asc' }
    });
  }

  /**
   * Retrieves faculty members linked to a subject (or in the same department)
   * For B.Ed. (1st Year) courses, broadens the pool to include B.Ed. faculty across sections.
   */
  public async getSubjectLinkedFaculty(subjectId?: string, departmentId?: string) {
    if (!subjectId && !departmentId) {
      throw new Error('Either subjectId or departmentId must be provided');
    }

    const linkedFacultyMap = new Map<string, any>();
    let targetDeptIds: string[] = [];

    if (subjectId) {
      const subject = await prisma.subject.findUnique({
        where: { id: subjectId },
        include: {
          assignments: {
            where: { status: 'ACTIVE' },
            include: {
              faculty: {
                select: { id: true, name: true, email: true, employeeId: true }
              }
            }
          }
        }
      });

      if (subject) {
        for (const a of subject.assignments) {
          if (a.faculty) {
            linkedFacultyMap.set(a.faculty.id, {
              ...a.faculty,
              isDirectlyAssigned: true
            });
          }
        }

        targetDeptIds.push(subject.departmentId);
        const isBed = SubjectCodeParser.isBedSubject(subject.subjectCode, subject.semesterLevel);
        if (isBed) {
          const bedDepts = await prisma.department.findMany({
            where: {
              departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] }
            },
            select: { id: true }
          });
          for (const bd of bedDepts) {
            if (!targetDeptIds.includes(bd.id)) targetDeptIds.push(bd.id);
          }
        }
      }
    }

    if (departmentId && !targetDeptIds.includes(departmentId)) {
      targetDeptIds.push(departmentId);
      const dept = await prisma.department.findUnique({ where: { id: departmentId } });
      if (dept && isBedDepartment(dept.departmentName)) {
        const bedDepts = await prisma.department.findMany({
          where: { departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] } },
          select: { id: true }
        });
        for (const bd of bedDepts) {
          if (!targetDeptIds.includes(bd.id)) targetDeptIds.push(bd.id);
        }
      }
    }

    // Also fetch other faculty in target departments for assignment flexibility
    const deptFaculty = await prisma.user.findMany({
      where: {
        departmentId: { in: targetDeptIds },
        status: 'ACTIVE',
        isDeleted: false,
        role: { roleName: { in: ['FACULTY', 'COORDINATOR'] } }
      },
      select: { id: true, name: true, email: true, employeeId: true }
    });

    for (const f of deptFaculty) {
      if (!linkedFacultyMap.has(f.id)) {
        linkedFacultyMap.set(f.id, {
          ...f,
          isDirectlyAssigned: false
        });
      }
    }

    return Array.from(linkedFacultyMap.values());
  }

  /**
   * Retrieves Branch Coordinators (users with COORDINATOR or ADMIN role) for a department.
   * If yearLevel / semesterLevel indicates 1st-year (B.Ed.), routes to B.Ed. Coordinator.
   */
  public async getBranchCoordinators(
    departmentId?: string,
    subjectId?: string,
    yearLevel?: string,
    semesterLevel?: string
  ) {
    let targetDeptId = departmentId;

    const isBedByLevel = (yearLevel && ['I', '1', '1st', 'First'].includes(yearLevel)) ||
                         (semesterLevel && ['1-1', '1-2', 'I-I', 'I-II', '1', '2'].includes(semesterLevel));

    if (isBedByLevel) {
      const bedDept = await prisma.department.findFirst({
        where: {
          departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] }
        }
      });
      if (bedDept) {
        targetDeptId = bedDept.id;
      }
    } else if (subjectId) {
      const subject = await prisma.subject.findUnique({
        where: { id: subjectId }
      });
      if (subject && SubjectCodeParser.isBedSubject(subject.subjectCode, subject.semesterLevel)) {
        const bedDept = await prisma.department.findFirst({
          where: {
            departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] }
          }
        });
        if (bedDept) {
          targetDeptId = bedDept.id;
        }
      }
    }

    const where: any = {
      status: 'ACTIVE',
      isDeleted: false,
      role: {
        roleName: { in: ['COORDINATOR', 'ADMIN'] }
      }
    };

    if (targetDeptId) {
      const dept = await prisma.department.findUnique({ where: { id: targetDeptId } });
      if (dept && isBedDepartment(dept.departmentName)) {
        const bedDepts = await prisma.department.findMany({
          where: {
            departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] }
          },
          select: { id: true }
        });
        where.departmentId = { in: bedDepts.map(d => d.id) };
      } else {
        where.departmentId = targetDeptId;
      }
    }

    const coordinators = await prisma.user.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        employeeId: true,
        departmentId: true,
        department: {
          select: { id: true, departmentName: true }
        },
        role: {
          select: { roleName: true }
        }
      },
      orderBy: { name: 'asc' }
    });

    return coordinators;
  }

  /**
   * Retrieves all script bundles allocated to a branch (for Branch Coordinator / HOD)
   * along with Subject Coordinator assignment info.
   * Supports B.Ed. virtual routing:
   * - B.Ed. combined coordinator/HOD receives ALL 1-1 and 1-2 script bundles across all branches.
   * - Branch coordinators (IT, CSE, etc.) manage upper years (2-1 through 4-2).
   */
  public async getBranchBundles(departmentId: string) {
    const dept = await prisma.department.findUnique({
      where: { id: departmentId }
    });
    const isBed = isBedDepartment(dept?.departmentName);

    const where: any = {
      isDeleted: false
    };

    if (isBed) {
      // B.Ed. Coordinator/HOD has combined authority over all 1st year subjects across all branches
      where.OR = [
        { departmentId },
        { semesterLevel: { in: ['1-1', '1-2', 'I-I', 'I-II', '1', '2'] } },
        { yearLevel: { in: ['I', '1', '1st', 'First'] } },
        {
          subject: {
            semesterLevel: { in: ['1-1', '1-2', 'I-I', 'I-II', '1', '2'] }
          }
        }
      ];
    } else {
      // Degree branch (e.g. IT, CSE, MECH) manages higher years (2-1 through 4-2).
      // Filter out 1-1 and 1-2 which are under B.Ed. combined authority.
      where.departmentId = departmentId;
      where.semesterLevel = { notIn: ['1-1', '1-2', 'I-I', 'I-II', '1', '2'] };
      where.yearLevel = { notIn: ['I', '1', '1st', 'First'] };
    }

    const bundles = await prisma.scriptBundle.findMany({
      where,
      include: {
        subject: {
          select: { id: true, subjectCode: true, subjectName: true }
        },
        department: {
          select: { id: true, departmentName: true }
        },
        academicYear: {
          select: { id: true, year: true }
        },
        regulation: {
          select: { id: true, name: true }
        },
        assignments: {
          where: { status: { not: ScriptAssignmentStatus.REVOKED } },
          include: {
            faculty: {
              select: { id: true, name: true, email: true, employeeId: true, role: { select: { roleName: true } } }
            },
            assignedBy: {
              select: { id: true, name: true, role: { select: { roleName: true } } }
            }
          },
          orderBy: { assignedAt: 'desc' }
        },
        files: {
          select: { id: true, fileName: true, relativePath: true, fileSize: true, mimeType: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return bundles.map((b) => {
      // Find assignment to faculty (Subject Coordinator) vs assignment to Coordinator
      const subjectCoordinatorAssignment = b.assignments.find(a => a.faculty.role.roleName === 'FACULTY');
      const branchCoordinatorAssignment = b.assignments.find(a => a.faculty.role.roleName === 'COORDINATOR');

      return {
        id: b.id,
        bundleName: b.bundleName,
        subject: b.subject,
        department: b.department,
        academicYear: b.academicYear,
        regulation: b.regulation,
        yearLevel: b.yearLevel,
        semesterLevel: b.semesterLevel,
        month: b.month,
        totalFiles: b.totalFiles,
        totalSizeBytes: b.totalSizeBytes.toString(),
        createdAt: b.createdAt,
        fileTree: this.storageService.buildFileTree(b.files),
        branchCoordinatorAssignment: branchCoordinatorAssignment ? {
          id: branchCoordinatorAssignment.id,
          coordinatorName: branchCoordinatorAssignment.faculty.name,
          assignedAt: branchCoordinatorAssignment.assignedAt
        } : null,
        subjectCoordinatorAssignment: subjectCoordinatorAssignment ? {
          id: subjectCoordinatorAssignment.id,
          facultyId: subjectCoordinatorAssignment.faculty.id,
          facultyName: subjectCoordinatorAssignment.faculty.name,
          facultyEmail: subjectCoordinatorAssignment.faculty.email,
          visibleFrom: subjectCoordinatorAssignment.visibleFrom,
          visibleUntil: subjectCoordinatorAssignment.visibleUntil,
          status: subjectCoordinatorAssignment.status,
          notes: subjectCoordinatorAssignment.notes
        } : null
      };
    });
  }

  /**
   * Branch Coordinator delegates a bundle to a Subject Coordinator with scheduled visibility
   */
  public async assignToSubjectCoordinator(
    bundleId: string,
    subjectCoordinatorId: string,
    branchCoordinatorId: string,
    visibleFrom: string,
    visibleUntil?: string,
    notes?: string
  ) {
    const bundle = await prisma.scriptBundle.findUnique({
      where: { id: bundleId }
    });
    if (!bundle) throw new Error('Script bundle not found');

    const faculty = await prisma.user.findUnique({
      where: { id: subjectCoordinatorId }
    });
    if (!faculty) throw new Error('Subject coordinator faculty member not found');

    const parsedVisibleFrom = new Date(visibleFrom);
    const parsedVisibleUntil = visibleUntil ? new Date(visibleUntil) : null;
    const now = new Date();

    // 2-minute tolerance for client-server clock skew so current assignments are immediately active
    const initialStatus = (now.getTime() + 120000) >= parsedVisibleFrom.getTime()
      ? ScriptAssignmentStatus.ACTIVE
      : ScriptAssignmentStatus.SCHEDULED;

    const assignment = await prisma.facultyScriptAssignment.upsert({
      where: {
        bundleId_facultyId: {
          bundleId,
          facultyId: subjectCoordinatorId
        }
      },
      update: {
        assignedById: branchCoordinatorId,
        visibleFrom: parsedVisibleFrom,
        visibleUntil: parsedVisibleUntil,
        status: initialStatus,
        notes: notes || null,
        unassignedAt: null
      },
      create: {
        bundleId,
        facultyId: subjectCoordinatorId,
        assignedById: branchCoordinatorId,
        visibleFrom: parsedVisibleFrom,
        visibleUntil: parsedVisibleUntil,
        status: initialStatus,
        notes: notes || null
      },
      include: {
        faculty: { select: { id: true, name: true, email: true } },
        bundle: { select: { id: true, bundleName: true, subjectId: true } }
      }
    });

    return assignment;
  }

  /**
   * Creates a new script bundle with multiple files preserving relative folder paths.
   * OBE In-charge can upload at branch/coordinator level without a mandatory subject filter.
   */
  public async createScriptBundle(bundleData: CreateBundleDTO, files: UploadedFileInfo[]) {
    if (!files || files.length === 0) {
      throw new Error('At least one script file must be uploaded');
    }

    // Try ensuring database table allows null subjectId if column was previously NOT NULL
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE "ScriptBundle" ALTER COLUMN "subjectId" DROP NOT NULL;`);
    } catch {
      // Ignore if not permitted or already altered
    }

    let departmentId = bundleData.departmentId;
    let subjectId: string | null = bundleData.subjectId && bundleData.subjectId.trim() !== '' ? bundleData.subjectId : null;

    // 1. Resolve subject if provided, else check 1st-year / B.Ed. status from yearLevel/semesterLevel
    if (subjectId) {
      const subject = await prisma.subject.findUnique({
        where: { id: subjectId }
      });
      if (subject) {
        departmentId = subject.departmentId || departmentId;
        if (SubjectCodeParser.isBedSubject(subject.subjectCode, subject.semesterLevel || bundleData.semesterLevel)) {
          const bedDept = await prisma.department.findFirst({
            where: { departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] } }
          });
          if (bedDept) departmentId = bedDept.id;
        }
      }
    } else {
      const isBed = (bundleData.yearLevel && ['I', '1', '1st', 'First'].includes(bundleData.yearLevel)) ||
                    (bundleData.semesterLevel && ['1-1', '1-2', 'I-I', 'I-II', '1', '2'].includes(bundleData.semesterLevel));
      if (isBed) {
        const bedDept = await prisma.department.findFirst({
          where: { departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] } }
        });
        if (bedDept) departmentId = bedDept.id;
      }
    }

    // 2. Validate Academic Year
    let validAcademicYearId = bundleData.academicYearId;
    const ay = await prisma.academicYear.findUnique({
      where: { id: bundleData.academicYearId }
    });
    if (!ay) {
      const defaultAy = await prisma.academicYear.findFirst();
      if (!defaultAy) throw new Error('No academic year configured in database');
      validAcademicYearId = defaultAy.id;
    }

    // 3. Validate Regulation if provided
    let validRegulationId: string | null = null;
    if (bundleData.regulationId && bundleData.regulationId !== 'undefined' && bundleData.regulationId.trim() !== '') {
      const reg = await prisma.regulation.findUnique({
        where: { id: bundleData.regulationId }
      });
      if (reg) validRegulationId = reg.id;
    }

    // 4. Create the ScriptBundle record in database with fallback if subjectId is strictly NOT NULL in remote DB
    let bundle: any;
    try {
      bundle = await prisma.scriptBundle.create({
        data: {
          bundleName: bundleData.bundleName,
          academicYearId: validAcademicYearId,
          regulationId: validRegulationId,
          departmentId: departmentId,
          yearLevel: bundleData.yearLevel,
          semesterLevel: bundleData.semesterLevel,
          month: bundleData.month,
          subjectId: subjectId,
          uploadedById: bundleData.uploadedById,
          totalFiles: files.length,
          totalSizeBytes: BigInt(files.reduce((acc, f) => acc + f.fileSize, 0))
        }
      });
    } catch (createErr: any) {
      if (createErr.message?.includes('subjectId') || createErr.code === 'P2011' || createErr.code === '23502') {
        const fallbackSub = await prisma.subject.findFirst({
          where: { departmentId: departmentId }
        }) || await prisma.subject.findFirst();

        bundle = await prisma.scriptBundle.create({
          data: {
            bundleName: bundleData.bundleName,
            academicYearId: validAcademicYearId,
            regulationId: validRegulationId,
            departmentId: departmentId,
            yearLevel: bundleData.yearLevel,
            semesterLevel: bundleData.semesterLevel,
            month: bundleData.month,
            subjectId: fallbackSub?.id || null,
            uploadedById: bundleData.uploadedById,
            totalFiles: files.length,
            totalSizeBytes: BigInt(files.reduce((acc, f) => acc + f.fileSize, 0))
          }
        });
      } else {
        throw createErr;
      }
    }

    // 5. Persist files to disk in batches of 15 to avoid Windows filesystem concurrency locks
    const fileRecordsData: any[] = [];
    const BATCH_SIZE = 15;
    for (let i = 0; i < files.length; i += BATCH_SIZE) {
      const batch = files.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map(async (file) => {
          const destinationPath = await this.storageService.saveFileToBundle(
            bundle.id,
            file.tempFilePath,
            file.relativePath
          );
          return {
            bundleId: bundle.id,
            fileName: file.fileName,
            relativePath: this.storageService.sanitizeRelativePath(file.relativePath),
            fileSize: Math.floor(file.fileSize || 0),
            mimeType: file.mimeType || 'application/octet-stream',
            storagePath: destinationPath
          };
        })
      );
      fileRecordsData.push(...batchResults);
    }

    // 6. Fast batch insert into database in a single round-trip
    await prisma.scriptFile.createMany({
      data: fileRecordsData
    });

    // 6b. Persist binary content to Postgres backup so scripts survive ephemeral container restarts
    await this.persistBundleBlobs(bundle.id);

    // 7. Auto-allocate to designated Branch Coordinator if selected upon upload
    if (bundleData.assignedCoordinatorId) {
      try {
        await this.assignBundle({
          bundleId: bundle.id,
          facultyId: bundleData.assignedCoordinatorId,
          assignedById: bundleData.uploadedById,
          visibleFrom: new Date().toISOString(),
          notes: 'Designated Branch Coordinator allocated during script bundle upload.'
        });
      } catch (assignErr: any) {
        logger.warn('Failed to auto-assign bundle to Branch Coordinator upon upload: ' + (assignErr?.message || assignErr));
      }
    }

    return {
      bundle: {
        ...bundle,
        totalSizeBytes: bundle.totalSizeBytes.toString()
      },
      filesCount: fileRecordsData.length
    };
  }

  /**
   * Ingests and extracts a compressed ZIP bundle, preserving all nested folders and script images.
   * OBE In-charge can upload at branch/coordinator level without a mandatory subject filter.
   */
  public async createScriptBundleFromZip(bundleData: CreateBundleDTO, tempZipPath: string) {
    try {
      await prisma.$executeRawUnsafe(`ALTER TABLE "ScriptBundle" ALTER COLUMN "subjectId" DROP NOT NULL;`);
    } catch {
      // Ignore
    }

    let departmentId = bundleData.departmentId;
    let subjectId: string | null = bundleData.subjectId && bundleData.subjectId.trim() !== '' ? bundleData.subjectId : null;

    // 1. Resolve subject if provided, else check 1st-year / B.Ed. status from yearLevel/semesterLevel
    if (subjectId) {
      const subject = await prisma.subject.findUnique({
        where: { id: subjectId }
      });
      if (subject) {
        departmentId = subject.departmentId || departmentId;
        if (SubjectCodeParser.isBedSubject(subject.subjectCode, subject.semesterLevel || bundleData.semesterLevel)) {
          const bedDept = await prisma.department.findFirst({
            where: { departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] } }
          });
          if (bedDept) departmentId = bedDept.id;
        }
      }
    } else {
      const isBed = (bundleData.yearLevel && ['I', '1', '1st', 'First'].includes(bundleData.yearLevel)) ||
                    (bundleData.semesterLevel && ['1-1', '1-2', 'I-I', 'I-II', '1', '2'].includes(bundleData.semesterLevel));
      if (isBed) {
        const bedDept = await prisma.department.findFirst({
          where: { departmentName: { in: ['BED', 'Basic Engineering Department', 'H&S', 'BSH', 'FED'] } }
        });
        if (bedDept) departmentId = bedDept.id;
      }
    }

    // 2. Validate Academic Year
    let validAcademicYearId = bundleData.academicYearId;
    const ay = await prisma.academicYear.findUnique({
      where: { id: bundleData.academicYearId }
    });
    if (!ay) {
      const defaultAy = await prisma.academicYear.findFirst();
      if (!defaultAy) throw new Error('No academic year configured in database');
      validAcademicYearId = defaultAy.id;
    }

    // 3. Validate Regulation if provided
    let validRegulationId: string | null = null;
    if (bundleData.regulationId && bundleData.regulationId !== 'undefined' && bundleData.regulationId.trim() !== '') {
      const reg = await prisma.regulation.findUnique({
        where: { id: bundleData.regulationId }
      });
      if (reg) validRegulationId = reg.id;
    }

    // 4. Create placeholder bundle record to get bundle.id with fallback if subjectId is strictly NOT NULL in remote DB
    let bundle: any;
    try {
      bundle = await prisma.scriptBundle.create({
        data: {
          bundleName: bundleData.bundleName,
          academicYearId: validAcademicYearId,
          regulationId: validRegulationId,
          departmentId: departmentId,
          yearLevel: bundleData.yearLevel,
          semesterLevel: bundleData.semesterLevel,
          month: bundleData.month,
          subjectId: subjectId,
          uploadedById: bundleData.uploadedById,
          totalFiles: 0,
          totalSizeBytes: BigInt(0)
        }
      });
    } catch (createErr: any) {
      if (createErr.message?.includes('subjectId') || createErr.code === 'P2011' || createErr.code === '23502') {
        const fallbackSub = await prisma.subject.findFirst({
          where: { departmentId: departmentId }
        }) || await prisma.subject.findFirst();

        bundle = await prisma.scriptBundle.create({
          data: {
            bundleName: bundleData.bundleName,
            academicYearId: validAcademicYearId,
            regulationId: validRegulationId,
            departmentId: departmentId,
            yearLevel: bundleData.yearLevel,
            semesterLevel: bundleData.semesterLevel,
            month: bundleData.month,
            subjectId: fallbackSub?.id || null,
            uploadedById: bundleData.uploadedById,
            totalFiles: 0,
            totalSizeBytes: BigInt(0)
          }
        });
      } else {
        throw createErr;
      }
    }

    // 5. Extract the ZIP archive directly into the bundle's directory
    const extractedFiles = await this.storageService.extractZipArchive(bundle.id, tempZipPath);

    if (extractedFiles.length === 0) {
      await prisma.scriptBundle.delete({ where: { id: bundle.id } });
      await this.storageService.deleteBundleDirectory(bundle.id);
      throw new Error('The uploaded ZIP archive did not contain any valid script files or images.');
    }

    // 6. Batch insert extracted file records into database
    const fileRecordsData = extractedFiles.map((file) => ({
      bundleId: bundle.id,
      fileName: file.fileName,
      relativePath: file.relativePath,
      fileSize: Math.floor(file.fileSize || 0),
      mimeType: file.mimeType,
      storagePath: file.storagePath
    }));

    await prisma.scriptFile.createMany({
      data: fileRecordsData
    });

    // 6b. Persist binary content to Postgres backup so scripts survive ephemeral container restarts
    await this.persistBundleBlobs(bundle.id);

    // 7. Update bundle with accurate total files and size
    const totalSizeBytes = BigInt(extractedFiles.reduce((acc, f) => acc + Math.floor(f.fileSize || 0), 0));
    const updatedBundle = await prisma.scriptBundle.update({
      where: { id: bundle.id },
      data: {
        totalFiles: extractedFiles.length,
        totalSizeBytes
      }
    });

    // 8. Auto-allocate to designated Branch Coordinator if selected upon upload
    if (bundleData.assignedCoordinatorId) {
      try {
        await this.assignBundle({
          bundleId: bundle.id,
          facultyId: bundleData.assignedCoordinatorId,
          assignedById: bundleData.uploadedById,
          visibleFrom: new Date().toISOString(),
          notes: 'Designated Branch Coordinator allocated during script ZIP upload.'
        });
      } catch (assignErr: any) {
        logger.warn('Failed to auto-assign bundle to Branch Coordinator upon ZIP upload: ' + (assignErr?.message || assignErr));
      }
    }

    return {
      bundle: {
        ...updatedBundle,
        totalSizeBytes: updatedBundle.totalSizeBytes.toString()
      },
      filesCount: extractedFiles.length
    };
  }

  /**
   * Retrieves script bundles with assignment status
   */
  public async getBundles(filters: {
    subjectId?: string;
    departmentId?: string;
    academicYearId?: string;
  }) {
    const where: any = { isDeleted: false };
    if (filters.subjectId) where.subjectId = filters.subjectId;
    if (filters.academicYearId) where.academicYearId = filters.academicYearId;

    if (filters.departmentId) {
      const dept = await prisma.department.findUnique({ where: { id: filters.departmentId } });
      if (dept && isBedDepartment(dept.departmentName)) {
        where.OR = [
          { departmentId: filters.departmentId },
          { semesterLevel: { in: ['1-1', '1-2', 'I-I', 'I-II', '1', '2'] } },
          { yearLevel: { in: ['I', '1', '1st', 'First'] } },
          { subject: { semesterLevel: { in: ['1-1', '1-2', 'I-I', 'I-II', '1', '2'] } } }
        ];
      } else {
        where.departmentId = filters.departmentId;
      }
    }

    const bundles = await prisma.scriptBundle.findMany({
      where,
      include: {
        subject: {
          select: { id: true, subjectCode: true, subjectName: true }
        },
        department: {
          select: { id: true, departmentName: true }
        },
        academicYear: {
          select: { id: true, year: true }
        },
        regulation: {
          select: { id: true, name: true }
        },
        uploadedBy: {
          select: { id: true, name: true, email: true }
        },
        assignments: {
          where: { status: { not: ScriptAssignmentStatus.REVOKED } },
          include: {
            faculty: {
              select: {
                id: true,
                name: true,
                email: true,
                employeeId: true,
                role: { select: { roleName: true } }
              }
            }
          },
          orderBy: { assignedAt: 'desc' }
        },
        _count: {
          select: { files: true }
        }
      },
      orderBy: { createdAt: 'desc' }
    });

    return bundles.map((b) => {
      const branchCoordinatorAssignment = b.assignments.find(
        (a) => a.faculty?.role?.roleName === 'COORDINATOR' || a.faculty?.role?.roleName === 'ADMIN'
      );
      const subjectCoordinatorAssignment = b.assignments.find(
        (a) => a.faculty?.role?.roleName === 'FACULTY'
      );

      return {
        ...b,
        totalSizeBytes: b.totalSizeBytes.toString(),
        branchCoordinatorAssignment: branchCoordinatorAssignment
          ? {
              id: branchCoordinatorAssignment.id,
              coordinatorName: branchCoordinatorAssignment.faculty.name,
              assignedAt: branchCoordinatorAssignment.assignedAt
            }
          : null,
        subjectCoordinatorAssignment: subjectCoordinatorAssignment
          ? {
              id: subjectCoordinatorAssignment.id,
              facultyId: subjectCoordinatorAssignment.faculty.id,
              facultyName: subjectCoordinatorAssignment.faculty.name,
              facultyEmail: subjectCoordinatorAssignment.faculty.email,
              visibleFrom: subjectCoordinatorAssignment.visibleFrom,
              visibleUntil: subjectCoordinatorAssignment.visibleUntil,
              status: subjectCoordinatorAssignment.status,
              notes: subjectCoordinatorAssignment.notes
            }
          : null
      };
    });
  }

  /**
   * Retrieves bundle details with full directory tree structure
   */
  public async getBundleDetails(bundleId: string) {
    const bundle = await prisma.scriptBundle.findUnique({
      where: { id: bundleId },
      include: {
        subject: true,
        department: true,
        academicYear: true,
        regulation: true,
        files: {
          select: {
            id: true,
            fileName: true,
            relativePath: true,
            fileSize: true,
            mimeType: true,
            createdAt: true
          }
        },
        assignments: {
          where: { status: { not: ScriptAssignmentStatus.REVOKED } },
          include: {
            faculty: {
              select: { id: true, name: true, email: true, employeeId: true }
            }
          }
        }
      }
    });

    if (!bundle) throw new Error('Script bundle not found');

    const tree = this.storageService.buildFileTree(bundle.files);

    return {
      ...bundle,
      totalSizeBytes: bundle.totalSizeBytes.toString(),
      fileTree: tree
    };
  }

  /**
   * Assigns a script bundle to a faculty member with a visibility timestamp
   */
  public async assignBundle(params: {
    bundleId: string;
    facultyId: string;
    assignedById: string;
    visibleFrom: string | Date;
    visibleUntil?: string | Date;
    notes?: string;
  }) {
    const { bundleId, facultyId, assignedById, visibleFrom, visibleUntil, notes } = params;

    const parsedVisibleFrom = new Date(visibleFrom);
    const parsedVisibleUntil = visibleUntil ? new Date(visibleUntil) : null;
    const now = new Date();

    const initialStatus = parsedVisibleFrom <= now
      ? ScriptAssignmentStatus.ACTIVE
      : ScriptAssignmentStatus.SCHEDULED;

    const assignment = await prisma.facultyScriptAssignment.upsert({
      where: {
        bundleId_facultyId: { bundleId, facultyId }
      },
      update: {
        assignedById,
        visibleFrom: parsedVisibleFrom,
        visibleUntil: parsedVisibleUntil,
        status: initialStatus,
        notes: notes || null,
        unassignedAt: null
      },
      create: {
        bundleId,
        facultyId,
        assignedById,
        visibleFrom: parsedVisibleFrom,
        visibleUntil: parsedVisibleUntil,
        status: initialStatus,
        notes: notes || null
      },
      include: {
        faculty: { select: { id: true, name: true, email: true } },
        bundle: { select: { id: true, bundleName: true, subjectId: true } }
      }
    });

    return assignment;
  }

  /**
   * Deassigns (revokes) a script assignment from a faculty member
   */
  public async deassignBundle(assignmentId: string) {
    const assignment = await prisma.facultyScriptAssignment.update({
      where: { id: assignmentId },
      data: {
        status: ScriptAssignmentStatus.REVOKED,
        unassignedAt: new Date()
      },
      include: {
        faculty: { select: { id: true, name: true } },
        bundle: { select: { bundleName: true } }
      }
    });

    return assignment;
  }

  /**
   * Retrieves scripts assigned to the logged-in faculty with time-gated access control
   */
  public async getFacultyScripts(facultyId: string) {
    const assignments = await prisma.facultyScriptAssignment.findMany({
      where: {
        facultyId,
        status: { not: ScriptAssignmentStatus.REVOKED }
      },
      include: {
        bundle: {
          include: {
            subject: {
              select: { id: true, subjectCode: true, subjectName: true }
            },
            department: {
              select: { id: true, departmentName: true }
            },
            academicYear: {
              select: { id: true, year: true }
            },
            regulation: {
              select: { id: true, name: true }
            },
            files: {
              select: {
                id: true,
                fileName: true,
                relativePath: true,
                fileSize: true,
                mimeType: true
              }
            }
          }
        },
        assignedBy: {
          select: { id: true, name: true }
        }
      },
      orderBy: { visibleFrom: 'desc' }
    });

    const now = new Date();

    return assignments.map((a) => {
      // 2-minute tolerance for client-server clock skew so newly assigned scripts are immediately unlocked
      const isUnlocked = (now.getTime() + 120000) >= new Date(a.visibleFrom).getTime();
      const isExpired = a.visibleUntil ? now > new Date(a.visibleUntil) : false;

      // Update DB status if it was SCHEDULED and is now unlocked
      if (isUnlocked && a.status === ScriptAssignmentStatus.SCHEDULED && !isExpired) {
        prisma.facultyScriptAssignment.update({
          where: { id: a.id },
          data: { status: ScriptAssignmentStatus.ACTIVE }
        }).catch(console.error);
      }

      // If unlocked, build full file tree
      const fileTree = isUnlocked && !isExpired
        ? this.storageService.buildFileTree(a.bundle.files)
        : [];

      return {
        assignmentId: a.id,
        status: isExpired ? 'EXPIRED' : isUnlocked ? 'ACTIVE' : 'SCHEDULED',
        isLocked: !isUnlocked || isExpired,
        visibleFrom: a.visibleFrom,
        visibleUntil: a.visibleUntil,
        notes: a.notes,
        assignedBy: a.assignedBy.name,
        assignedByRole: (a.assignedBy as any).role?.roleName || 'COORDINATOR',
        bundle: {
          id: a.bundle.id,
          bundleName: a.bundle.bundleName,
          subject: a.bundle.subject,
          department: a.bundle.department,
          academicYear: a.bundle.academicYear,
          regulation: a.bundle.regulation,
          yearLevel: a.bundle.yearLevel,
          semesterLevel: a.bundle.semesterLevel,
          month: a.bundle.month,
          totalFiles: a.bundle.totalFiles,
          totalSizeBytes: a.bundle.totalSizeBytes.toString(),
          fileTree: fileTree,
          files: isUnlocked && !isExpired ? a.bundle.files : []
        }
      };
    });
  }

  /**
   * Retrieves a file for download/viewing with strict time-gate validation
   */
  public async getFileForDownload(fileId: string, userId: string, userRole: string) {
    const file = await prisma.scriptFile.findUnique({
      where: { id: fileId },
      include: {
        bundle: {
          include: {
            assignments: {
              where: { facultyId: userId }
            }
          }
        }
      }
    });

    if (!file) throw new Error('File not found');

    // OBE In-charge, Admin, and Branch Coordinator can view anytime
    if (userRole === 'OBE_INCHARGE' || userRole === 'ADMIN' || userRole === 'COORDINATOR') {
      return file;
    }

    // For Faculty: verify active assignment and timestamp schedule
    const assignment = file.bundle.assignments.find((a) => a.facultyId === userId);
    if (!assignment || assignment.status === ScriptAssignmentStatus.REVOKED) {
      throw new Error('Access denied: You are not assigned to this script bundle');
    }

    const now = new Date();
    // 2-minute tolerance for client-server clock skew
    if ((now.getTime() + 120000) < new Date(assignment.visibleFrom).getTime()) {
      throw new Error(`Scripts are scheduled and locked until ${assignment.visibleFrom.toISOString()}`);
    }

    if (assignment.visibleUntil && now > new Date(assignment.visibleUntil)) {
      throw new Error('Access expired: The scheduled evaluation window has closed');
    }

    return file;
  }

  /**
   * Ensures ScriptFileBlob table exists and stores binary copies for uploaded files in Postgres
   * so uploaded script images/PDFs remain accessible across container redeploys.
   */
  private async ensureBlobTableExists(): Promise<void> {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "ScriptFileBlob" (
        "fileId" TEXT PRIMARY KEY REFERENCES "ScriptFile"("id") ON DELETE CASCADE,
        "content" BYTEA NOT NULL,
        "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
  }

  private async persistBundleBlobs(bundleId: string): Promise<void> {
    try {
      await this.ensureBlobTableExists();
      const files = await prisma.scriptFile.findMany({
        where: { bundleId },
        select: { id: true, storagePath: true }
      });

      const BLOB_BATCH = 10;
      for (let i = 0; i < files.length; i += BLOB_BATCH) {
        const chunk = files.slice(i, i + BLOB_BATCH);
        await Promise.all(
          chunk.map(async (f) => {
            try {
              const buffer = await fs.readFile(f.storagePath);
              await prisma.$executeRawUnsafe(
                `INSERT INTO "ScriptFileBlob" ("fileId", "content") VALUES ($1, decode($2, 'base64')) ON CONFLICT ("fileId") DO NOTHING`,
                f.id,
                buffer.toString('base64')
              );
            } catch (err: any) {
              logger.warn(`Failed persisting blob for file ${f.id}: ${err?.message || err}`);
            }
          })
        );
      }
    } catch (err: any) {
      logger.warn(`ScriptFileBlob persistence skipped for bundle ${bundleId}: ${err?.message || err}`);
    }
  }

  /**
   * Resolves a script file's disk path or falls back to its persisted Postgres blob buffer.
   */
  public async resolveFileBinaryOrPath(file: {
    id: string;
    bundleId: string;
    relativePath: string;
    storagePath: string;
  }): Promise<{ diskPath: string | null; buffer: Buffer | null }> {
    const existingDiskPath = await this.storageService.resolveExistingPath(
      file.storagePath,
      file.bundleId,
      file.relativePath
    );
    if (existingDiskPath) {
      return { diskPath: existingDiskPath, buffer: null };
    }

    try {
      const rows = await prisma.$queryRawUnsafe<{ content: Buffer | Uint8Array }[]>(
        `SELECT "content" FROM "ScriptFileBlob" WHERE "fileId" = $1 LIMIT 1`,
        file.id
      );
      if (rows && rows.length > 0 && rows[0].content) {
        const buffer = Buffer.isBuffer(rows[0].content) ? rows[0].content : Buffer.from(rows[0].content);
        // Best-effort re-cache onto local disk for fast subsequent reads
        fs.mkdir(path.dirname(file.storagePath), { recursive: true })
          .then(() => fs.writeFile(file.storagePath, buffer))
          .catch(() => {});
        return { diskPath: null, buffer };
      }
    } catch {
      // Table may not exist yet for legacy bundles
    }

    return { diskPath: null, buffer: null };
  }
}
