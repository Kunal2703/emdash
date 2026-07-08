# Wraps the community EKS module: control plane, OIDC (IRSA), core add-ons, and
# one ASG-backed managed node group. Cluster Autoscaler discovery tags are set
# so the platform-layer autoscaler can drive this ASG.

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.0"

  cluster_name    = var.cluster_name
  cluster_version = var.cluster_version

  vpc_id                   = var.vpc_id
  subnet_ids               = var.app_subnet_ids
  control_plane_subnet_ids = var.app_subnet_ids

  cluster_endpoint_public_access  = var.cluster_endpoint_public_access
  cluster_endpoint_private_access = true

  enable_irsa = true

  # Grant the Terraform-running principal (emdash-poc) Kubernetes admin via an
  # EKS access entry — otherwise kubectl is denied ("must be logged in").
  enable_cluster_creator_admin_permissions = true

  # Fixed, readable names — no auto-generated hex/timestamp suffixes.
  iam_role_use_name_prefix               = false
  iam_role_name                          = "${var.cluster_name}-cluster-role"
  cluster_security_group_use_name_prefix = false
  cluster_security_group_name            = "${var.cluster_name}-cluster-sg"
  node_security_group_use_name_prefix    = false
  node_security_group_name               = "${var.cluster_name}-node-sg"

  cluster_addons = {
    coredns    = {}
    kube-proxy = {}
    vpc-cni    = {}
  }

  eks_managed_node_groups = {
    default = {
      name            = "${var.cluster_name}-default"
      use_name_prefix = false

      iam_role_use_name_prefix = false
      iam_role_name            = "${var.cluster_name}-node-role"

      instance_types = var.node_instance_types
      capacity_type  = var.node_capacity_type

      min_size     = var.node_min
      max_size     = var.node_max
      desired_size = var.node_desired
      disk_size    = var.node_disk_gib

      labels = { workload = "emdash" }

      tags = {
        "k8s.io/cluster-autoscaler/enabled"             = "true"
        "k8s.io/cluster-autoscaler/${var.cluster_name}" = "owned"
      }
    }
  }

  tags = var.tags
}
