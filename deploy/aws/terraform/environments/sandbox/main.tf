locals {
  name = var.cluster_name
  tags = { Project = var.project, Environment = "sandbox" }
}

module "network" {
  source       = "../../modules/network"
  name         = local.name
  region       = var.region
  cluster_name = var.cluster_name
  vpc_cidr     = var.vpc_cidr
  az_count     = var.az_count
  tags         = local.tags
}

module "eks" {
  source                         = "../../modules/eks"
  cluster_name                   = var.cluster_name
  cluster_version                = var.cluster_version
  vpc_id                         = module.network.vpc_id
  app_subnet_ids                 = module.network.app_subnet_ids
  cluster_endpoint_public_access = var.cluster_endpoint_public_access
  node_instance_types            = var.node_instance_types
  node_capacity_type             = var.node_capacity_type
  node_min                       = var.node_min
  node_max                       = var.node_max
  node_desired                   = var.node_desired
  tags                           = local.tags
}

module "database" {
  source                  = "../../modules/database"
  name                    = local.name
  vpc_id                  = module.network.vpc_id
  subnet_ids              = module.network.data_subnet_ids
  node_security_group_id  = module.eks.node_security_group_id
  instance_class          = var.db_instance_class
  multi_az                = var.db_multi_az
  backup_retention_period = var.db_backup_retention
  deletion_protection     = var.db_deletion_protection
  sslmode                 = var.db_sslmode
  tags                    = local.tags
}

module "storage" {
  source      = "../../modules/storage"
  name        = local.name
  domain_name = var.domain_name
  tags        = local.tags
}

module "secrets" {
  source         = "../../modules/secrets"
  name           = local.name
  database_url   = module.database.database_url
  encryption_key = var.emdash_encryption_key
  tags           = local.tags
}

# --- IRSA roles (app + external-secrets). LB-controller + cluster-autoscaler
#     roles are created alongside the platform Helm layer. ---

data "aws_iam_policy_document" "app_s3" {
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:ListBucket"]
    resources = [module.storage.bucket_arn, "${module.storage.bucket_arn}/*"]
  }
}

module "irsa_app" {
  source               = "../../modules/irsa"
  role_name            = "${local.name}-app"
  oidc_provider_arn    = module.eks.oidc_provider_arn
  oidc_provider        = module.eks.oidc_provider
  namespace            = "emdash"
  service_account      = "emdash"
  attach_inline_policy = true
  policy_json          = data.aws_iam_policy_document.app_s3.json
  tags                 = local.tags
}

data "aws_iam_policy_document" "eso" {
  statement {
    effect    = "Allow"
    actions   = ["secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret"]
    resources = ["${module.secrets.secret_arn}*"]
  }
}

module "irsa_external_secrets" {
  source               = "../../modules/irsa"
  role_name            = "${local.name}-external-secrets"
  oidc_provider_arn    = module.eks.oidc_provider_arn
  oidc_provider        = module.eks.oidc_provider
  namespace            = "external-secrets"
  service_account      = "external-secrets"
  attach_inline_policy = true
  policy_json          = data.aws_iam_policy_document.eso.json
  tags                 = local.tags
}

# Platform-controller roles use the maintained AWS-provided policies
# (large + frequently updated) via the community IAM module.
module "irsa_lb_controller" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.0"

  role_name                              = "${local.name}-lb-controller"
  attach_load_balancer_controller_policy = true

  oidc_providers = {
    main = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["kube-system:aws-load-balancer-controller"]
    }
  }
  tags = local.tags
}

module "irsa_cluster_autoscaler" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.0"

  role_name                        = "${local.name}-cluster-autoscaler"
  attach_cluster_autoscaler_policy = true
  cluster_autoscaler_cluster_names = [var.cluster_name]

  oidc_providers = {
    main = {
      provider_arn               = module.eks.oidc_provider_arn
      namespace_service_accounts = ["kube-system:cluster-autoscaler"]
    }
  }
  tags = local.tags
}

# --- Bastion: the work box (docker/kubectl/helm/terraform) inside the VPC ---
module "bastion" {
  source       = "../../modules/bastion"
  name         = local.name
  vpc_id       = module.network.vpc_id
  subnet_id    = module.network.public_subnet_ids[0]
  region       = var.region
  cluster_name = var.cluster_name
  tags         = local.tags
}

# Grant the bastion instance role Kubernetes admin so kubectl works on it.
resource "aws_eks_access_entry" "bastion" {
  cluster_name  = module.eks.cluster_name
  principal_arn = module.bastion.iam_role_arn
  type          = "STANDARD"
}

resource "aws_eks_access_policy_association" "bastion_admin" {
  cluster_name  = module.eks.cluster_name
  principal_arn = module.bastion.iam_role_arn
  policy_arn    = "arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy"
  access_scope { type = "cluster" }
}
