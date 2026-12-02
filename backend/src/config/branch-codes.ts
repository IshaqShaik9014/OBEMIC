export interface DepartmentCodeConfig {
  departmentCode: string;
  subjectCodeToken: string;
  subjectCodeTokens: string[];
  departmentName: string;
  aliases: string[];
}

export const DEPARTMENT_CONFIGS: DepartmentCodeConfig[] = [
  {
    departmentCode: 'CSE',
    subjectCodeToken: 'CS',
    subjectCodeTokens: ['CS', 'CSE'],
    departmentName: 'Computer Science and Engineering',
    aliases: ['CSE', 'COMPUTER SCIENCE AND ENGINEERING', 'COMPUTER SCIENCE ENGINEERING', 'COMPUTER SCIENCE', 'COMP SCI'],
  },
  {
    departmentCode: 'IT',
    subjectCodeToken: 'IT',
    subjectCodeTokens: ['IT', 'INF'],
    departmentName: 'Information Technology',
    aliases: ['IT', 'INFORMATION TECHNOLOGY', 'INFO TECH'],
  },
  {
    departmentCode: 'AIDS',
    subjectCodeToken: 'DS',
    subjectCodeTokens: ['DS', 'AD', 'AIDS', 'AI&DS', 'AI'],
    departmentName: 'Artificial Intelligence and Data Science',
    aliases: ['AIDS', 'AI&DS', 'ARTIFICIAL INTELLIGENCE AND DATA SCIENCE', 'AI AND DS', 'AI & DS', 'DATA SCIENCE', 'AI'],
  },
  {
    departmentCode: 'AIML',
    subjectCodeToken: 'ML',
    subjectCodeTokens: ['ML', 'AM', 'AIML', 'AI&ML'],
    departmentName: 'Artificial Intelligence and Machine Learning',
    aliases: ['AIML', 'AI&ML', 'ARTIFICIAL INTELLIGENCE AND MACHINE LEARNING', 'AI AND ML', 'AI & ML', 'MACHINE LEARNING'],
  },
  {
    departmentCode: 'ECE',
    subjectCodeToken: 'EC',
    subjectCodeTokens: ['EC', 'ECE'],
    departmentName: 'Electronics and Communication Engineering',
    aliases: ['ECE', 'ELECTRONICS AND COMMUNICATION ENGINEERING', 'ELECTRONICS & COMMUNICATION ENGINEERING', 'ELECTRONICS'],
  },
  {
    departmentCode: 'EEE',
    subjectCodeToken: 'EE',
    subjectCodeTokens: ['EE', 'EEE'],
    departmentName: 'Electrical and Electronics Engineering',
    aliases: ['EEE', 'ELECTRICAL AND ELECTRONICS ENGINEERING', 'ELECTRICAL & ELECTRONICS ENGINEERING', 'ELECTRICAL'],
  },
  {
    departmentCode: 'CIVIL',
    subjectCodeToken: 'CV',
    subjectCodeTokens: ['CV', 'CE', 'CIVIL'],
    departmentName: 'Civil Engineering',
    aliases: ['CIVIL', 'CE', 'CIVIL ENGINEERING'],
  },
  {
    departmentCode: 'MECH',
    subjectCodeToken: 'ME',
    subjectCodeTokens: ['ME', 'MECH'],
    departmentName: 'Mechanical Engineering',
    aliases: ['MECH', 'ME', 'MECHANICAL ENGINEERING', 'MECHANICAL'],
  },
  {
    departmentCode: 'CSBS',
    subjectCodeToken: 'CB',
    subjectCodeTokens: ['CB', 'CSBS'],
    departmentName: 'Computer Science and Business Systems',
    aliases: ['CSBS', 'CS & BS', 'COMPUTER SCIENCE AND BUSINESS SYSTEMS'],
  },
  {
    departmentCode: 'BED',
    subjectCodeToken: 'HS',
    subjectCodeTokens: ['BED', 'BS', 'HS', 'ES', 'SH', 'HU', 'FED', 'ENG', 'MAT', 'PHY', 'CHY', 'TNP', 'PD'],
    departmentName: 'Basic Engineering Department',
    aliases: [
      'BED', 'B.ED', 'B.ED.', 'BASIC ENGINEERING', 'BASIC ENGINEERING DEPARTMENT',
      'FRESHERS', 'FIRST YEAR', '1ST YEAR', 'H&S', 'HS', 'H & S', 'BSH', 'FED',
      'HUMANITIES AND SCIENCES', 'BASIC SCIENCES AND HUMANITIES',
      'HUMANITIES AND BASIC SCIENCES', 'FRESHMAN ENGINEERING', 'HUMANITIES',
      'TNP', 'TRAINING AND PLACEMENT', 'T&P', 'TRAINING',
      'DIPLOMA', 'POLYTECHNIC',
      'PD', 'PHYSICAL DIRECTOR', 'PERSONALITY DEVELOPMENT', 'SPORTS', 'PHYSICAL EDUCATION'
    ],
  },
  {
    departmentCode: 'MBA',
    subjectCodeToken: 'MB',
    subjectCodeTokens: ['MB', 'MS', 'MG', 'MBA'],
    departmentName: 'Management Studies',
    aliases: ['MBA', 'MS', 'SMS', 'MANAGEMENT STUDIES', 'MASTER OF BUSINESS ADMINISTRATION', 'MANAGEMENT'],
  },
];

/**
 * Universal Inter-departmental / Foundational / Elective Subject Tokens
 * These subject codes are taught across multiple departments (e.g. English, Math, MEFA, Electives).
 */
export const INTERDEPARTMENTAL_TOKENS = new Set([
  'HS', // Humanities & Social Sciences (English, Professional Communication, Ethics)
  'BS', // Basic Sciences (Mathematics, Physics, Chemistry, Environmental Science)
  'ES', // Engineering Sciences (Engineering Mechanics, Basic Electrical, Workshop, Programming)
  'MB', // Management / MBA
  'MS', // Management Science / Managerial Economics (MEFA)
  'MG', // Management General
  'MC', // Mandatory Courses (Constitution of India, Indian Traditional Knowledge)
  'OE', // Open Elective (inter-disciplinary courses offered to all branches)
  'PE', // Professional Elective
  'PR', // Project Work
  'PW', // Practical / Project Work
  'AC', // Audit Course
  'SD', // Skill Development / Soft Skills
  'SE', // Skill Enhancement
  'IN', // Internship
  'HU', // Humanities
  'SH', // Sciences and Humanities
  'FED',// Freshman Engineering
]);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks if a department name or code corresponds to the Basic Engineering Department (B.Ed. / Freshers)
 */
export function isBedDepartment(deptNameOrCode?: string | null): boolean {
  if (!deptNameOrCode) return false;
  const normalized = deptNameOrCode.trim().toUpperCase();
  const bedAliases = [
    'BED', 'B.ED', 'B.ED.', 'BASIC ENGINEERING', 'BASIC ENGINEERING DEPARTMENT',
    'FRESHERS', 'FIRST YEAR', '1ST YEAR', 'BSH', 'FED', 'H&S', 'HS',
    'HUMANITIES AND SCIENCES', 'BASIC SCIENCES AND HUMANITIES',
    'HUMANITIES AND BASIC SCIENCES', 'FRESHMAN ENGINEERING'
  ];
  if (bedAliases.includes(normalized)) return true;

  return bedAliases.some(alias => {
    const pattern = new RegExp(`(?:^|[^A-Z0-9])${escapeRegExp(alias)}(?:$|[^A-Z0-9])`);
    return pattern.test(normalized) || (alias.length >= 6 && normalized.includes(alias));
  });
}

/**
 * Checks if a token represents an inter-departmental, foundational, or elective subject
 */
export function isInterdepartmentalToken(token: string): boolean {
  if (!token) return false;
  return INTERDEPARTMENTAL_TOKENS.has(token.trim().toUpperCase());
}

/**
 * Resolves a canonical Department Code from a raw string (e.g. from an Excel heading or user input).
 * Prioritizes exact matches first, then longest word-boundary matches, then long substring matches
 * so short aliases like 'AI' or 'ME' do not hijack distinct branches like 'AIML' or 'MANAGEMENT'.
 */
export function resolveDepartmentCodeByAlias(rawString: string): DepartmentCodeConfig | null {
  if (!rawString) return null;
  const normalized = rawString.trim().toUpperCase();

  // Pass 1: Exact match against code, full name, or explicit aliases
  const exactMatch = DEPARTMENT_CONFIGS.find(
    config =>
      config.departmentCode === normalized ||
      config.departmentName.toUpperCase() === normalized ||
      config.aliases.includes(normalized)
  );
  if (exactMatch) return exactMatch;

  // Pass 2: Word-boundary match across all configs, picking the longest matched term
  let bestBoundaryMatch: { config: DepartmentCodeConfig; matchLen: number } | null = null;

  for (const config of DEPARTMENT_CONFIGS) {
    const candidates = [config.departmentCode, config.departmentName.toUpperCase(), ...config.aliases];
    for (const candidate of candidates) {
      const pattern = new RegExp(`(?:^|[^A-Z0-9])${escapeRegExp(candidate)}(?:$|[^A-Z0-9])`);
      if (pattern.test(normalized)) {
        if (!bestBoundaryMatch || candidate.length > bestBoundaryMatch.matchLen) {
          bestBoundaryMatch = { config, matchLen: candidate.length };
        }
      }
    }
  }
  if (bestBoundaryMatch) return bestBoundaryMatch.config;

  // Pass 3: Longer substring fallback (length >= 4) so 2-3 char tokens never cause false positives
  let bestSubstringMatch: { config: DepartmentCodeConfig; matchLen: number } | null = null;
  for (const config of DEPARTMENT_CONFIGS) {
    const candidates = [config.departmentCode, config.departmentName.toUpperCase(), ...config.aliases];
    for (const candidate of candidates) {
      if (candidate.length >= 4 && normalized.includes(candidate)) {
        if (!bestSubstringMatch || candidate.length > bestSubstringMatch.matchLen) {
          bestSubstringMatch = { config, matchLen: candidate.length };
        }
      }
    }
  }

  return bestSubstringMatch ? bestSubstringMatch.config : null;
}

/**
 * Builds the standardized initial password for staff accounts: Branch@StaffId (e.g. BED@2135, CSE@1382).
 */
export function buildStandardStaffPassword(branchCode?: string | null, employeeId?: string | null): string {
  const resolved = branchCode ? resolveDepartmentCodeByAlias(branchCode) : null;
  const cleanBranch = (resolved?.departmentCode || branchCode || 'MIC').trim().toUpperCase();
  const cleanId = (employeeId || 'STAFF').trim();
  return `${cleanBranch}@${cleanId}`;
}

/**
 * Resolves a Department Code Config based on the extracted subject code token (e.g. "ME", "CS", "HS", "MB")
 */
export function resolveDepartmentConfigBySubjectToken(token: string): DepartmentCodeConfig | null {
  if (!token) return null;
  const normalized = token.trim().toUpperCase();
  
  return DEPARTMENT_CONFIGS.find(
    config => 
      config.subjectCodeToken === normalized || 
      (config.subjectCodeTokens && config.subjectCodeTokens.includes(normalized))
  ) || null;
}
