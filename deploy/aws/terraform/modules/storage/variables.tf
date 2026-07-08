variable "name" { type = string }

variable "domain_name" {
  type        = string
  default     = ""
  description = "App FQDN — allowed CORS origin for signed uploads. Empty ⇒ '*' (sandbox/ALB-DNS testing)."
}

variable "tags" {
  type    = map(string)
  default = {}
}
