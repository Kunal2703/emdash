variable "role_name" { type = string }

variable "oidc_provider_arn" {
  type        = string
  description = "EKS OIDC provider ARN (from the eks module)"
}

variable "oidc_provider" {
  type        = string
  description = "OIDC issuer URL without https:// (from the eks module)"
}

variable "namespace" { type = string }
variable "service_account" { type = string }

variable "subject_condition_test" {
  type        = string
  default     = "StringEquals"
  description = "IAM condition operator for the OIDC sub match (StringEquals, or StringLike for a wildcard namespace)."
}

variable "attach_inline_policy" {
  type        = bool
  default     = false
  description = "Whether to attach policy_json as an inline policy. Set true when passing policy_json (a bool is required so count is known at plan time)."
}

variable "policy_json" {
  type        = string
  default     = ""
  description = "Inline IAM policy document (used when attach_inline_policy = true)."
}

variable "policy_arns" {
  type    = list(string)
  default = []
}

variable "tags" {
  type    = map(string)
  default = {}
}
