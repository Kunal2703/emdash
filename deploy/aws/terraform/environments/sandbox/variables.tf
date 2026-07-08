variable "region" {
  type    = string
  default = "eu-north-1" # Stockholm
}

variable "aws_account_id" {
  type        = string
  default     = "459893259786"
  description = "Guardrail — the only account emdash infra may be created in."
}

variable "console_admin_principal_arns" {
  type        = list(string)
  default     = ["arn:aws:iam::459893259786:user/kunal"]
  description = "IAM principals granted EKS cluster-admin (so they can view/manage the cluster in the AWS console + kubectl)."
}

variable "project" {
  type    = string
  default = "emdash"
}

variable "cluster_name" {
  type    = string
  default = "emdash-sandbox"
}

# Optional for the sandbox test: we reach the app via the ALB's own DNS over
# HTTP, so no domain / cert is needed yet. Leave empty; wire Route 53 + ACM
# later when we add HTTPS.
variable "domain_name" {
  type    = string
  default = ""
}

variable "acm_certificate_arn" {
  type    = string
  default = ""
}

variable "emdash_encryption_key" {
  type      = string
  sensitive = true
}

# --- network ---
variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}
variable "az_count" {
  type    = number
  default = 2
}

# --- eks ---
variable "cluster_version" {
  type    = string
  default = "1.34"
}
variable "cluster_endpoint_public_access" {
  type    = bool
  default = true
}
variable "node_instance_types" {
  type    = list(string)
  default = ["t3.medium"]
}
variable "node_capacity_type" {
  type    = string
  default = "ON_DEMAND"
}
variable "node_min" {
  type    = number
  default = 2
}
variable "node_max" {
  type    = number
  default = 4
}
variable "node_desired" {
  type    = number
  default = 2
}

# --- database ---
variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}
variable "db_multi_az" {
  type    = bool
  default = false
}
variable "db_backup_retention" {
  type    = number
  default = 1
}
variable "db_deletion_protection" {
  type    = bool
  default = false
}
variable "db_sslmode" {
  type    = string
  default = "no-verify"
}
