import { IsString, IsOptional, IsObject, IsEnum } from 'class-validator';
import { ProjectStatus } from '../entities/project.entity';

export class UpdateProjectDto {
  @IsString()
  @IsOptional()
  description?: string;

  @IsEnum(ProjectStatus)
  @IsOptional()
  status?: ProjectStatus;

  @IsObject()
  @IsOptional()
  requirements?: Record<string, any>;

  @IsObject()
  @IsOptional()
  generatedArtifacts?: Record<string, any>;

  @IsString()
  @IsOptional()
  n8nWorkflowId?: string;

  @IsString()
  @IsOptional()
  errorMessage?: string;
}
