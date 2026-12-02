# DeployMind — AWS Canary Deployment Blueprint

This document specifies how DeployMind's local `CanaryController` contract maps to AWS infrastructure for production canary rollouts.

## Implemented Locally vs. Required in AWS

| Capability | Local Docker Compose (Implemented & Verified) | AWS Production Requirement (Not Yet Provisioned) |
|---|---|---|
| Dual Version Runtime | `task_service` (`v1.0.0-stable`) + `task_service_canary` (`v1.1.0-canary`) | Two ECS Fargate Services (or CodeDeploy ECS blue/green task sets) |
| Weighted Traffic Split | Gateway `CanaryController` (`select_target` 100-slot weighted router) | Application Load Balancer (`elbv2:ModifyRule` with `ForwardConfig.TargetGroups`) |
| Health & SLO Telemetry | Gateway background monitor polling `/health`, error rate %, avg latency ms | ALB Target Group health checks + CloudWatch Alarms (`HTTPCode_Target_5XX_Count`, `TargetResponseTime`) |
| Progressive Promotion | Automated step loop (`[10, 25, 50, 100]` or `[5, 15, 50, 100]`) + manual `POST /canary/promote` | AWS CodeDeploy `ECSCanary10Percent5Minutes` / Lambda calling `elbv2:ModifyRule` |
| Automatic Rollback | Instant weight -> `0%` on health/5xx/latency breach + `POST /canary/rollback` | CodeDeploy automatic rollback triggered by CloudWatch Alarm breach |
| Shared Task State | SQLite WAL volume shared across stable & canary containers | Amazon RDS (PostgreSQL) or Amazon DynamoDB |

## AWS ALB Weighted Target Group Payload Example

When adapting `CanaryController` to call AWS `boto3.client("elbv2").modify_rule(...)`:

```json
{
  "RuleArn": "arn:aws:elasticloadbalancing:us-east-1:123456789012:listener-rule/app/deploymind-alb/...",
  "Actions": [
    {
      "Type": "forward",
      "ForwardConfig": {
        "TargetGroups": [
          {
            "TargetGroupArn": "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/task-service-stable/...",
            "Weight": 90
          },
          {
            "TargetGroupArn": "arn:aws:elasticloadbalancing:us-east-1:123456789012:targetgroup/task-service-canary/...",
            "Weight": 10
          }
        ],
        "TargetGroupStickinessConfig": {
          "Enabled": false
        }
      }
    }
  ]
}
```

## Required AWS Resources Before Production Deployment

1. **VPC & Security Groups** isolating ALB (public subnets) from ECS tasks & RDS (private subnets).
2. **ECS Cluster + Task Definitions** (`gateway`, `task_service`, `task_service_canary`, `worker_service`) pulling from Amazon ECR.
3. **Application Load Balancer + Target Groups** (`task-service-stable-tg` and `task-service-canary-tg`).
4. **IAM Role** granting Gateway / CodeDeploy `elasticloadbalancing:ModifyRule`, `ecs:UpdateService`, and `cloudwatch:DescribeAlarms`.
5. **Managed Database (RDS / DynamoDB)** replacing `/data/tasks.db` SQLite for multi-AZ ECS Fargate scaling.
6. **S3 + CloudFront (or Nginx container)** serving the compiled `frontend/dist` bundle with HTTPS and configured `CORS_ORIGINS`.
