variable "name" { type = string }

variable "database_url" {
  type      = string
  sensitive = true
}

variable "encryption_key" {
  type        = string
  sensitive   = true
  description = "EMDASH_ENCRYPTION_KEY — from `npx emdash secrets generate`"
}

variable "tags" {
  type    = map(string)
  default = {}
}
