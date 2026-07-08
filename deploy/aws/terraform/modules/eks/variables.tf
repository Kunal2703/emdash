variable "cluster_name" { type = string }

variable "cluster_version" {
  type    = string
  default = "1.34"
}

variable "vpc_id" { type = string }

variable "app_subnet_ids" {
  type        = list(string)
  description = "Private app subnets for nodes + control-plane ENIs"
}

variable "cluster_endpoint_public_access" {
  type    = bool
  default = true # sandbox convenience; production sets false
}

# --- ASG-backed managed node group ---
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

variable "node_disk_gib" {
  type    = number
  default = 20
}

variable "tags" {
  type    = map(string)
  default = {}
}
