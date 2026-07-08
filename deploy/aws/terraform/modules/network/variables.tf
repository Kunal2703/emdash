variable "name" {
  type        = string
  description = "Resource name prefix, e.g. emdash-sandbox"
}

variable "region" {
  type        = string
  description = "AWS region — used for the S3 gateway endpoint service name"
}

variable "cluster_name" {
  type        = string
  description = "EKS cluster name — used for subnet discovery tags"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "az_count" {
  type    = number
  default = 2
}

variable "tags" {
  type    = map(string)
  default = {}
}
