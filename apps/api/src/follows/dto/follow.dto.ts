import { IsUUID } from 'class-validator';
import type { FollowRequest } from '@encre-et-plume/shared';

export class FollowDto implements FollowRequest {
  @IsUUID()
  creatorId!: string;
}
