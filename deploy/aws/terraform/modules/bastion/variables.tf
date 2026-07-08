variable "name" { type = string }
variable "vpc_id" { type = string }

variable "subnet_id" {
  type        = string
  description = "Public subnet — the bastion gets a public IP + internet egress"
}

variable "region" { type = string }
variable "cluster_name" { type = string }

variable "instance_type" {
  type    = string
  default = "t3.large" # 8 GiB — comfortable for docker/pnpm builds
}

variable "root_volume_gib" {
  type    = number
  default = 40 # docker images + node_modules
}

# Optional SSH. Empty ssh_ingress_cidr => SSM-only (no inbound port open).
variable "ssh_ingress_cidr" {
  type    = string
  default = ""
}
variable "key_name" {
  type    = string
  default = ""
}

variable "tags" {
  type    = map(string)
  default = {}
}
