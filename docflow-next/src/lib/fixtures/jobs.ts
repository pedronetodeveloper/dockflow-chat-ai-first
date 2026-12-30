type JobLike = {
  readonly job_id: string;
  readonly title: string;
  readonly team: string;
  readonly seniority: 'junior' | 'pleno' | 'senior' | 'staff';
  readonly skills: readonly string[];
  readonly location: string;
  readonly status: 'aberta' | 'pausada' | 'fechada';
};

export const jobs = [
  {
    job_id: 'JOB_101',
    title: 'Backend Python · onboarding',
    team: 'DocFlow Platform',
    seniority: 'senior',
    skills: ['Python', 'AWS', 'FastAPI', 'serverless'],
    location: 'Remoto BR',
    status: 'aberta',
  },
  {
    job_id: 'JOB_108',
    title: 'RAG / Search Engineer',
    team: 'Talent Intelligence',
    seniority: 'pleno',
    skills: ['Python', 'OpenSearch', 'LangChain'],
    location: 'Híbrido · SP',
    status: 'aberta',
  },
  {
    job_id: 'JOB_112',
    title: 'Frontend React · console ops',
    team: 'Produto Hiring',
    seniority: 'senior',
    skills: ['React', 'TypeScript', 'Vite'],
    location: 'Remoto BR',
    status: 'aberta',
  },
  {
    job_id: 'JOB_095',
    title: 'Platform · Redis & K8s',
    team: 'SRE',
    seniority: 'senior',
    skills: ['Kubernetes', 'Redis', 'Terraform'],
    location: 'Remoto BR',
    status: 'aberta',
  },
] as const satisfies readonly JobLike[];
