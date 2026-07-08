variable "name" { type = string }
variable "vpc_id" { type = string }

variable "subnet_ids" {
  type        = list(string)
  description = "Isolated data-tier subnets"
}

variable "node_security_group_id" {
  type        = string
  description = "EKS node SG — the only source allowed to reach :5432"
}

variable "instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "engine_version" {
  type    = string
  default = "16"
}

variable "db_name" {
  type    = string
  default = "emdash"
}

variable "db_username" {
  type    = string
  default = "emdash"
}

variable "allocated_storage" {
  type    = number
  default = 20
}

variable "max_allocated_storage" {
  type    = number
  default = 100
}

variable "multi_az" {
  type    = bool
  default = false
}

variable "backup_retention_period" {
  type    = number
  default = 1
}

variable "deletion_protection" {
  type    = bool
  default = false
}

variable "sslmode" {
  type    = string
  default = "no-verify" # POC; production pins the RDS CA and uses verify-full
}

variable "tags" {
  type    = map(string)
  default = {}
}
