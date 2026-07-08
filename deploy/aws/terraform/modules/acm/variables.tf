variable "domain_name" { type = string } # *.emdash.myscalablesite.com

variable "tags" {
  type    = map(string)
  default = {}
}
